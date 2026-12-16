"""Watch feed, step 2: timed Chinese subtitles for a batch of YouTube videos.

For each video id it uses the creator's own Chinese subtitles when there are any; otherwise it
downloads the audio and transcribes it with faster-whisper (Whisper on the CPU). Traditional
characters are converted to simplified. Writes one JSON file per video into the output folder:

  {"id", "src": "cc" | "asr", "cues": [{"s": start, "e": end, "text": "..."}]}
  {"id", "reject": "not-chinese" | "no-speech" | ...}
  {"id", "error": "..."}

Usage: python3 scripts/watch/media.py <ids file> <output dir>

Environment: WHISPER_DEVICE (auto, cuda or cpu), WHISPER_MODEL (default large-v3 on a GPU,
medium on the CPU), YTDLP_COOKIES (path to a cookies.txt, optional).
"""

import json
import os
import re
import sys
import tempfile
import time
import urllib.request

import yt_dlp

try:
    import opencc

    _t2s = opencc.OpenCC("t2s")
except Exception:  # pragma: no cover - the pure-Python package names the config differently
    from opencc import OpenCC  # type: ignore

    _t2s = OpenCC("t2s")


def to_simplified(text: str) -> str:
    return _t2s.convert(text)


HAN = re.compile(r"[㐀-鿿豈-﫿]")
KANA_HANGUL = re.compile(r"[぀-ヿ가-힯]")
# Characters only written Cantonese uses (the same as looksCantonese in state.ts). Whisper writes
# Cantonese speech as standard Chinese, so the title and creator subtitles are the clue; Mandarin
# pinyin would be wrong for it.
CANTONESE = re.compile(r"[嘅咗嚟喺啲睇嘢佢哋咩乜冇唔畀攞嗰]")
# Whisper's well-known inventions over music or silence in Chinese.
HALLUCINATIONS = re.compile(
    r"(请不吝|点赞|订阅|转发|打赏|明镜|字幕由|字幕志愿者|感谢观看|谢谢观看|欢迎订阅|中文字幕|Amara|YoYo Television|优优独播剧场)"
    # Advert lines read out or invented over the end of a clip.
    r"|微信号|加微信|加我微信|免费咨询|互联网创业教练"
)
# Cues are split at these, or when they get long, so each fits under the video.
BREAK_AFTER = "。！？!?；;，,、…"
MAX_CUE_CHARS = 18

ZH_SUB_LANGS = ["zh-Hans", "zh-CN", "zh", "zh-SG", "zh-Hant", "zh-TW", "zh-HK"]

_model = None


def _cuda_ready() -> bool:
    """Whether an NVIDIA GPU can be used. On Windows, cuBLAS and cuDNN come from the nvidia-*
    pip packages (requirements-gpu.txt), whose DLL folders have to be added by hand."""
    try:
        import ctranslate2

        if ctranslate2.get_cuda_device_count() < 1:
            return False
    except Exception:
        return False
    if os.name == "nt":
        import importlib.util

        for pkg in ("nvidia.cublas", "nvidia.cudnn", "nvidia.cuda_runtime"):
            try:
                spec = importlib.util.find_spec(pkg)
            except ModuleNotFoundError:
                spec = None
            for loc in (spec.submodule_search_locations or []) if spec else []:
                b = os.path.join(loc, "bin")
                if os.path.isdir(b):
                    os.add_dll_directory(b)
                    os.environ["PATH"] = b + os.pathsep + os.environ.get("PATH", "")
    return True


def model():
    """Whisper large-v3 on an NVIDIA GPU when there is one (WHISPER_DEVICE=auto), else on the CPU."""
    global _model
    if _model is not None:
        return _model
    from faster_whisper import WhisperModel

    want = os.environ.get("WHISPER_DEVICE", "auto")
    if want in ("auto", "cuda") and _cuda_ready():
        name = os.environ.get("WHISPER_MODEL", "large-v3")
        try:
            m = WhisperModel(name, device="cuda", compute_type="float16")
            # A missing cuDNN only shows up when decoding, so try a second of silence first.
            import numpy as np

            list(m.transcribe(np.zeros(16000, dtype=np.float32), language="zh")[0])
            print(f"Loaded Whisper {name} on the GPU", flush=True)
            _model = m
            return _model
        except Exception as e:
            print(f"GPU not usable ({str(e).splitlines()[0][:200]}); using the CPU", flush=True)
    name = os.environ.get("WHISPER_MODEL_CPU", os.environ.get("WHISPER_MODEL", "medium"))
    threads = os.cpu_count() or 4
    _model = WhisperModel(name, device="cpu", compute_type="int8", cpu_threads=threads)
    print(f"Loaded Whisper {name} on {threads} CPU threads", flush=True)
    return _model


def ydl_options(**extra):
    opts = {
        "quiet": True,
        "no_warnings": True,
        "noprogress": True,
        "socket_timeout": 30,
        "retries": 3,
        # yt-dlp needs a JavaScript runtime for YouTube: Deno if installed, otherwise Node.
        "js_runtimes": {"deno": {}, "node": {}},
    }
    cookies = os.environ.get("YTDLP_COOKIES")
    if cookies and os.path.exists(cookies) and os.path.getsize(cookies) > 0:
        opts["cookiefile"] = cookies
    opts.update(extra)
    return opts


def parse_json3(data: dict) -> list:
    """YouTube's json3 subtitle format: events with a start, a duration and text segments."""
    cues = []
    for ev in data.get("events", []):
        segs = ev.get("segs")
        if not segs:
            continue
        text = "".join(s.get("utf8", "") for s in segs).replace("\n", " ").strip()
        if not text:
            continue
        s = ev.get("tStartMs", 0) / 1000
        e = s + ev.get("dDurationMs", 0) / 1000
        cues.append({"s": round(s, 2), "e": round(e, 2), "text": text})
    return cues


def creator_subtitles(info: dict):
    """The creator's own Chinese subtitles (never YouTube's machine translations), as cues."""
    subs = info.get("subtitles") or {}
    for lang in ZH_SUB_LANGS + sorted(k for k in subs if k.startswith("zh")):
        tracks = subs.get(lang)
        if not tracks:
            continue
        track = next((t for t in tracks if t.get("ext") == "json3"), None)
        if not track:
            continue
        with urllib.request.urlopen(track["url"], timeout=30) as r:
            cues = parse_json3(json.loads(r.read().decode("utf-8")))
        if cues:
            return cues
    return None


def split_words(words: list) -> list:
    """Whisper words (with timings) → short cues, broken at punctuation, pauses or a length limit."""
    cues, cur = [], []

    def flush():
        if cur:
            text = "".join(w.word for w in cur).strip()
            if text:
                cues.append({"s": round(cur[0].start, 2), "e": round(cur[-1].end, 2), "text": text})
            cur.clear()

    for w in words:
        if cur and (w.start - cur[-1].end > 0.6):
            flush()
        cur.append(w)
        text = "".join(x.word for x in cur).strip()
        if text and (text[-1] in BREAK_AFTER or len(text) >= MAX_CUE_CHARS):
            flush()
    flush()
    return cues


def transcribe(video_id: str, workdir: str):
    path_tpl = os.path.join(workdir, f"{video_id}.%(ext)s")
    with yt_dlp.YoutubeDL(ydl_options(format="bestaudio[ext=m4a]/bestaudio/best", outtmpl=path_tpl)) as ydl:
        ydl.download([f"https://www.youtube.com/watch?v={video_id}"])
    audio = next(os.path.join(workdir, f) for f in os.listdir(workdir) if f.startswith(video_id + "."))
    m = model()
    try:
        # Mandarin only: Cantonese and other languages would get the wrong pinyin.
        _, info = m.transcribe(audio, language=None, beam_size=1, vad_filter=True, without_timestamps=True)
        lang, prob = info.language, info.language_probability
        if lang != "zh" or prob < 0.6:  # Cantonese is "yue" in large-v3
            return None, f"not-chinese:{lang}:{prob:.2f}"
        segments, _ = m.transcribe(
            audio,
            language="zh",
            beam_size=5,
            vad_filter=True,
            word_timestamps=True,
            condition_on_previous_text=False,
            # A simplified-Chinese prompt with punctuation nudges the output to match.
            initial_prompt="以下是普通话的句子，有标点符号。",
        )
        words = []
        for seg in segments:
            if seg.no_speech_prob > 0.6 and seg.avg_logprob < -1.0:
                continue
            if HALLUCINATIONS.search(seg.text):
                continue
            words.extend(seg.words or [])
        return split_words(words), None
    finally:
        for f in os.listdir(workdir):
            if f.startswith(video_id + "."):
                os.remove(os.path.join(workdir, f))


def process(video_id: str, workdir: str) -> dict:
    with yt_dlp.YoutubeDL(ydl_options(skip_download=True)) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False)
    lang = (info.get("language") or "").lower()
    if lang and (not lang.startswith("zh") or lang in ("zh-hk", "yue")):
        return {"id": video_id, "reject": f"language:{lang}"}
    if CANTONESE.search((info.get("title") or "") + (info.get("description") or "")[:300]):
        return {"id": video_id, "reject": "cantonese"}
    cues = creator_subtitles(info)
    src = "cc"
    if not cues:
        cues, reason = transcribe(video_id, workdir)
        src = "asr"
        if reason:
            return {"id": video_id, "reject": reason}
    for c in cues:
        c["text"] = to_simplified(re.sub(r"\s+", " ", c["text"]).strip())
    cues = [c for c in cues if c["text"] and not HALLUCINATIONS.search(c["text"])]
    text = "".join(c["text"] for c in cues)
    han = len(HAN.findall(text))
    if han < 12:
        return {"id": video_id, "reject": "no-speech"}
    if len(CANTONESE.findall(text)) >= 3:
        return {"id": video_id, "reject": "cantonese"}
    if KANA_HANGUL.search(text) or han < 0.5 * len(re.sub(r"[\s\W\d]", "", text)):
        return {"id": video_id, "reject": "not-chinese"}
    return {"id": video_id, "src": src, "cues": cues}


def main():
    ids_file, out_dir = sys.argv[1], sys.argv[2]
    os.makedirs(out_dir, exist_ok=True)
    ids = [line.strip() for line in open(ids_file, encoding="utf-8") if line.strip()]
    with tempfile.TemporaryDirectory() as workdir:
        for vid in ids:
            t0 = time.time()
            try:
                result = process(vid, workdir)
            except Exception as e:  # one bad video never stops the batch
                msg = str(e).splitlines()[0][:300] if str(e) else type(e).__name__
                result = {"id": vid, "error": msg}
            took = time.time() - t0
            status = result.get("src") or ("reject " + result["reject"] if "reject" in result else "error " + result.get("error", ""))
            print(f"{vid}: {status} ({took:.0f}s)", flush=True)
            with open(os.path.join(out_dir, f"{vid}.json"), "w", encoding="utf-8") as f:
                json.dump(result, f, ensure_ascii=False)


if __name__ == "__main__":
    main()

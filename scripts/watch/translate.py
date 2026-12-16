"""Watch feed: English translations for the subtitles.

Reads videos/<id>.json files in the feed data that have no translation yet, groups their subtitle
lines into sentences, and translates each video's sentences together (so each line has the rest
of the video as context) with a small instruction-following model on the GPU. Writes the result
into the same file as

  "sents": [{"a": first cue index, "b": last cue index, "en": "English"}]

The app shows a sentence's English under every subtitle line it covers.

Usage: python3 scripts/watch/translate.py <watch-data dir> [--minutes N] [--redo] [--only ID,ID]

Environment: TRANSLATE_MODEL (default Qwen/Qwen2.5-3B-Instruct). Needs torch and transformers;
without a CUDA GPU it does nothing (a 3B model on the CPU would take most of the hour).
"""

import json
import os
import re
import sys
import time

MODEL = os.environ.get("TRANSLATE_MODEL", "Qwen/Qwen2.5-3B-Instruct")
END = "。！？!?…"
PAUSE = "，,；;："
# Long unpunctuated runs (common in creators' subtitles) are cut at a cue boundary once this long,
# or at a comma once half as long, so a sentence's English stays with the lines it belongs to.
MAX_GROUP_CHARS = 30
# Bumped when translations get better: videos translated by an older version are done again.
VERSION = 2
HAN = re.compile(r"[\u3400-\u9fff]")

SYSTEM = (
    "You translate the subtitles of short Chinese videos into natural, simple English for a "
    "learner of Chinese. Keep the meaning of each line; keep names as they are (in pinyin if they "
    "are Chinese). Lines may be pieces of a longer sentence: translate each piece on its own line "
    "and never move words to another line. Write only English, never Chinese characters. Reply "
    "with exactly one numbered line for every numbered line you get, in the same order, and "
    "nothing else."
)

SINGLE = (
    "Translate this piece of a Chinese video's subtitles into simple, natural English. Write only "
    "the English, with no Chinese characters, no notes and no quotation marks."
)


def groups(cues: list) -> list:
    """Cue index ranges that make up sentences: up to an end mark; long runs at a pause or a length."""
    out, start, length = [], 0, 0
    for i, c in enumerate(cues):
        text = "".join(c["w"])
        length += len(text)
        last = text[-1] if text else ""
        if last in END or length >= MAX_GROUP_CHARS or (last in PAUSE and length >= MAX_GROUP_CHARS // 2) or i == len(cues) - 1:
            out.append((start, i))
            start, length = i + 1, 0
    return out


def bad(zh: str, en: str) -> bool:
    """English that's missing, still has Chinese in it, or is the Chinese copied over."""
    return not en.strip() or bool(HAN.search(en)) or en.strip() == zh.strip()


class Translator:
    def __init__(self):
        import torch
        from transformers import AutoModelForCausalLM, AutoTokenizer

        self.torch = torch
        self.tok = AutoTokenizer.from_pretrained(MODEL)
        self.model = AutoModelForCausalLM.from_pretrained(MODEL, torch_dtype=torch.float16, device_map="cuda")
        self.model.eval()
        print(f"Loaded {MODEL} on the GPU", flush=True)

    def ask(self, title: str, lines: list) -> list:
        numbered = "\n".join(f"{i + 1}. {t}" for i, t in enumerate(lines))
        messages = [
            {"role": "system", "content": SYSTEM},
            {"role": "user", "content": f"Video title: {title}\n\n{numbered}"},
        ]
        prompt = self.tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
        inputs = self.tok(prompt, return_tensors="pt").to("cuda")
        with self.torch.no_grad():
            out = self.model.generate(**inputs, max_new_tokens=60 * len(lines) + 40, do_sample=False)
        reply = self.tok.decode(out[0][inputs["input_ids"].shape[1]:], skip_special_tokens=True)
        found = {}
        for line in reply.splitlines():
            m = re.match(r"^\s*(\d+)[.):：、]\s*(.+?)\s*$", line)
            if m and 1 <= int(m.group(1)) <= len(lines):
                found.setdefault(int(m.group(1)) - 1, m.group(2))
        return [found.get(i, "") for i in range(len(lines))]

    def generate(self, messages: list, max_new: int) -> str:
        prompt = self.tok.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
        inputs = self.tok(prompt, return_tensors="pt").to("cuda")
        with self.torch.no_grad():
            out = self.model.generate(**inputs, max_new_tokens=max_new, do_sample=False)
        return self.tok.decode(out[0][inputs["input_ids"].shape[1]:], skip_special_tokens=True).strip()

    def single(self, title: str, lines: list, i: int) -> str:
        """One line on its own, with the lines around it as context."""
        before = "".join(lines[max(0, i - 2):i])
        after = "".join(lines[i + 1:i + 3])
        ask = f"Video title: {title}\nBefore it: {before or '(start)'}\nAfter it: {after or '(end)'}\n\nTranslate only this: {lines[i]}"
        reply = self.generate([{"role": "system", "content": SINGLE}, {"role": "user", "content": ask}], 120)
        reply = reply.splitlines()[0] if reply else ""
        return re.sub(r'^(english|translation)\s*[:：]\s*', "", reply, flags=re.I).strip().strip('"“”')

    def translate(self, title: str, lines: list) -> list:
        result = []
        # Long videos in parts, so the reply stays short enough to keep its numbering.
        for k in range(0, len(lines), 25):
            part = lines[k:k + 25]
            got = self.ask(title, part)
            # Anything skipped or left in Chinese, one line at a time with a stricter ask.
            for i, en in enumerate(got):
                if bad(part[i], en):
                    again = self.single(title, part, i)
                    if not bad(part[i], again) or not en.strip():
                        got[i] = again
            result.extend(got)
        return result


def main():
    data_dir = sys.argv[1]
    minutes = float(sys.argv[sys.argv.index("--minutes") + 1]) if "--minutes" in sys.argv else 15
    deadline = time.time() + minutes * 60
    try:
        import torch

        if not torch.cuda.is_available():
            print("No CUDA GPU for translating; skipping.", flush=True)
            return
    except ImportError:
        print("torch isn't installed; skipping translations.", flush=True)
        return
    only = set(sys.argv[sys.argv.index("--only") + 1].split(",")) if "--only" in sys.argv else None
    vdir = os.path.join(data_dir, "videos")
    todo = []
    for name in sorted(os.listdir(vdir)) if os.path.isdir(vdir) else []:
        path = os.path.join(vdir, name)
        with open(path, encoding="utf-8") as f:
            v = json.load(f)
        if only and v.get("id") not in only:
            continue
        if v.get("cues") and ("sents" not in v or v.get("tv", 1) < VERSION or "--redo" in sys.argv):
            todo.append((path, v))
    if not todo:
        return
    print(f"Translating {len(todo)} videos", flush=True)
    tr = Translator()
    done = 0
    for path, v in todo:
        if time.time() > deadline:
            break
        spans = groups(v["cues"])
        lines = ["".join("".join(c["w"]) for c in v["cues"][a:b + 1]) for a, b in spans]
        try:
            english = tr.translate(v.get("t", ""), lines)
        except Exception as e:  # one bad video never stops the rest
            print(f"{v['id']}: translation failed ({str(e).splitlines()[0][:200]})", flush=True)
            continue
        v["sents"] = [{"a": a, "b": b, "en": en} for (a, b), en in zip(spans, english)]
        v["tv"] = VERSION
        left = sum(bad(zh, en) for zh, en in zip(lines, english))
        if left:
            print(f"{v['id']}: {left} of {len(lines)} sentences still without clean English", flush=True)
        with open(path, "w", encoding="utf-8") as f:
            json.dump(v, f, ensure_ascii=False)
            f.write("\n")
        done += 1
    print(f"Translated {done} videos", flush=True)


if __name__ == "__main__":
    main()

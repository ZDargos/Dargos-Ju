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
import difflib
import re
import sys
import time

# Qwen2.5-7B in 4 bits fits an 8 GB GPU and follows instructions far better than the 3B model,
# which drifted between lines and rarely punctuated cleanly. The 3B model is the fallback.
MODEL = os.environ.get("TRANSLATE_MODEL", "Qwen/Qwen2.5-7B-Instruct")
FALLBACK_MODEL = "Qwen/Qwen2.5-3B-Instruct"
END = "。！？!?…"
PAUSE = "，,；;："
# Long unpunctuated runs (common in creators' subtitles) are cut at a cue boundary once this long,
# or at a comma once half as long, so a sentence's English stays with the lines it belongs to.
MAX_GROUP_CHARS = 30
# Bumped when translations get better: videos translated by an older version are done again.
VERSION = 4
HAN = re.compile(r"[\u3400-\u9fff]")
# Letters, digits and Han characters: what punctuation restoring must leave exactly as it was.
CONTENT = re.compile(r"[\w\u3400-\u9fff]")
PUNCT_ASK = (
    "This is a transcript of Chinese speech with little or no punctuation. Add Chinese punctuation "
    "(，。？！、) where the sentences and pauses are. Do not add, remove, replace or reorder any "
    "other character. Reply with the punctuated text only."
)
ADVERT = re.compile(r"微信号|加微信|加我微信|免费咨询|互联网创业|本人联系|秒结到账|\d{6,}")
CHATTER = re.compile(r"translat|here'?s|here is|specified part|numbered line|the (given|following) (line|text)", re.I)
PUNCT_PART = 40
MAX_CUE_CHARS = 18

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
    """English that's missing, still has Chinese in it, is the Chinese copied over, or looks like
    another line's: numbers or Latin words that only one side has (580, TVBS, Google)."""
    if not en.strip() or HAN.search(en) or en.strip() == zh.strip():
        return True
    if CHATTER.search(en):
        return True
    # A long run of pinyin-like words with tone marks: the Chinese spelled out, not translated.
    if len(re.findall(r"[āáǎàēéěèīíǐìōóǒòūúǔùǖǘǚǜ]", en)) > 3:
        return True
    zh_marks = set(re.findall(r"\d+|[A-Za-z]{2,}", zh))
    en_text = en.lower().replace(",", "")
    if any(m.lower() not in en_text for m in zh_marks):
        return True
    zh_digits = set(re.findall(r"\d+", zh))
    return any(d not in zh_digits for d in re.findall(r"\d+", en.replace(",", "")) if len(d) >= 2)


def content(text: str) -> str:
    return "".join(CONTENT.findall(text))


def sparse_punctuation(cues: list) -> bool:
    """Whether the subtitles run on without punctuation (Whisper does that now and then)."""
    text = "".join("".join(c["w"]) for c in cues)
    han = len(HAN.findall(text))
    marks = sum(text.count(ch) for ch in END + PAUSE + "、")
    longest = max((len(run) for run in re.split(f"[{END}{PAUSE}、]", text)), default=0)
    return (han >= 20 and marks * 25 < han) or longest >= 40


def transfer_punctuation(original: str, reply: str) -> tuple:
    """Puts the punctuation of `reply` (the model's punctuated copy) into `original`, matching
    the two character by character, so small changes the model makes to the words don't matter.
    Returns the punctuated original and how much of it matched (0 to 1)."""
    o = content(original)
    chars, after = [], {}
    for ch in reply:
        if CONTENT.match(ch):
            chars.append(ch)
        elif ch.strip() and chars and ch in END + PAUSE + "、":
            after[len(chars) - 1] = ch
    m = difflib.SequenceMatcher(None, o, "".join(chars), autojunk=False)
    marks, matched = {}, 0
    for a, b, size in m.get_matching_blocks():
        matched += size
        for k in range(size):
            if b + k in after:
                marks[a + k] = after[b + k]
    out, idx = "", 0
    for ch in original:
        out += ch
        if CONTENT.match(ch):
            if idx in marks and idx < len(o) - 1:
                out += marks[idx]
            idx += 1
    return out, matched / max(1, len(o))


def recue(cues: list, punctuated: str) -> list:
    """Splits the words again into subtitle lines at the punctuation in `punctuated` (the same
    text with punctuation added): lines end at a sentence end, at a pause once 8 characters
    long, at a gap in the speech or at 18 characters, and never inside a word. Times within an
    old line are shared out by characters."""
    items = []  # (word, pinyin, start, end)
    for c in cues:
        n = sum(len(w) for w in c["w"]) or 1
        pos = 0
        for w, py in zip(c["w"], c["p"]):
            t0 = c["s"] + (c["e"] - c["s"]) * pos / n
            pos += len(w)
            items.append((w, py, t0, c["s"] + (c["e"] - c["s"]) * pos / n))
    # Walk the punctuated text alongside the words, adding the punctuation it has after each word.
    out, k = [], 0
    for idx, (w, py, t0, t1) in enumerate(items):
        if not content(w):
            out.append((w, py, t0, t1))
            continue
        for ch in w:
            if not CONTENT.match(ch):
                continue
            while k < len(punctuated) and not CONTENT.match(punctuated[k]):
                k += 1
            k += 1  # the character itself (the texts were checked to match)
        out.append((w, py, t0, t1))
        added = ""
        while k < len(punctuated) and not CONTENT.match(punctuated[k]):
            added += punctuated[k]
            k += 1
        added = added.strip()
        nxt = items[idx + 1][0] if idx + 1 < len(items) else ""
        if added and content(nxt):  # don't double punctuation the subtitles already had
            out.append((added, "", t1, t1))
    new, cur, length = [], [], 0

    def flush():
        nonlocal cur, length
        if cur:
            new.append({"s": round(cur[0][2], 2), "e": round(max(cur[-1][3], cur[0][2] + 0.3), 2), "w": [x[0] for x in cur], "p": [x[1] for x in cur]})
        cur, length = [], 0

    for idx, it in enumerate(out):
        if cur and content(it[0]) and it[2] - cur[-1][3] > 0.6 and length >= 4:
            flush()
        if cur and content(it[0]) and length + len(it[0]) > MAX_CUE_CHARS:
            flush()
        cur.append(it)
        length += len(it[0]) if content(it[0]) else 0
        last = it[0][-1]
        if last in END or (last in PAUSE + "、" and length >= 8):
            flush()
    flush()
    return new


def fix_leftover_chinese(en: str, dictionary: dict) -> str:
    """Last resort for a word or two the model kept in Chinese: the word's first English meaning
    from the dictionary (葱 → scallion), or its pinyin for names (相声 → xiàngsheng). Lines with
    more Chinese than that are left for the retry."""
    def sub(m):
        word = m.group(0)
        entry = (dictionary.get(word) or [None])[0]
        if entry:
            gloss = re.sub(r"\(.*?\)|\[.*?\]", "", entry["defs"][0]).split(";")[0].strip() if entry.get("defs") else ""
            if gloss and not re.match(r"^(surname|variant|see |old variant|abbr|CL:)", gloss, re.I) and len(gloss) <= 30:
                return f" {gloss} "
            return f" {entry['py'].replace(' ', '')} "
        return f" {''.join((dictionary.get(ch) or [{'py': ch}])[0]['py'] for ch in word)} "

    if len(HAN.findall(en)) > 4:
        return en
    out = re.sub(r"[\u3400-\u9fff]+", sub, en)
    return re.sub(r"\s+([,.!?;:])", r"\1", re.sub(r"\s{2,}", " ", out)).strip()


class Translator:
    def __init__(self):
        import torch
        from transformers import AutoModelForCausalLM, AutoTokenizer

        self.torch = torch
        try:
            from transformers import BitsAndBytesConfig

            quant = BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type="nf4", bnb_4bit_compute_dtype=torch.float16)
            self.tok = AutoTokenizer.from_pretrained(MODEL)
            self.model = AutoModelForCausalLM.from_pretrained(MODEL, quantization_config=quant, device_map="cuda")
            name = MODEL + " (4-bit)"
        except Exception as e:
            print(f"Could not load {MODEL} in 4 bits ({str(e).splitlines()[0][:200]}); using {FALLBACK_MODEL}", flush=True)
            self.tok = AutoTokenizer.from_pretrained(FALLBACK_MODEL)
            self.model = AutoModelForCausalLM.from_pretrained(FALLBACK_MODEL, torch_dtype=torch.float16, device_map="cuda")
            name = FALLBACK_MODEL
        self.model.eval()
        print(f"Loaded {name} on the GPU", flush=True)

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

    def punctuate(self, vid: str, cues: list) -> list:
        """Adds punctuation to subtitles that run on without it, in parts of about 40 characters
        ending at a subtitle line. Returns the cues split again at it, or the cues unchanged when
        nothing could be added."""
        parts, cur = [], ""
        for c in cues:
            cur += "".join(c["w"])
            if len(cur) >= PUNCT_PART:
                parts.append(cur)
                cur = ""
        if cur:
            parts.append(cur)
        result, kept = "", 0
        for part in parts:
            if len(re.findall(f"[{END}{PAUSE}、]", part)) * 15 >= len(part):
                result += part  # already punctuated
                continue
            reply = self.generate([{"role": "system", "content": PUNCT_ASK}, {"role": "user", "content": part}], len(part) * 2 + 40)
            fixed, share = transfer_punctuation(part, reply)
            if share >= 0.85 and fixed != part:
                result += fixed
                kept += 1
            else:
                print(f"{vid}: punctuation refused ({share:.0%} matched): {part}", flush=True)
                result += part
        return recue(cues, result) if kept else cues

    def translate(self, title: str, lines: list) -> list:
        result = []
        # Long videos in parts, so the reply stays short enough to keep its numbering.
        for k in range(0, len(lines), 25):
            part = lines[k:k + 25]
            got = self.ask(title, part)
            # Lines that look wrong, one at a time with the lines around them. When several do,
            # the reply has probably drifted, so every line of the part is asked on its own.
            wrong = [i for i, en in enumerate(got) if bad(part[i], en)]
            if len(wrong) >= 2:
                wrong = list(range(len(part)))
            for i in wrong:
                again = self.single(title, part, i)
                # Keep the new English unless it's worse: the old one was fine and the new one isn't.
                if again and (not bad(part[i], again) or bad(part[i], got[i])):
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
        # Advert lines over the end of a clip, then punctuation for subtitles that have none.
        # (and the lines either side, which hold the rest of the advert).
        hit = {i for i, c in enumerate(v["cues"]) if ADVERT.search("".join(c["w"]))}
        hit |= {i + d for i in hit for d in (-1, 1)} if hit else set()
        v["cues"] = [c for i, c in enumerate(v["cues"]) if i not in hit]
        if sparse_punctuation(v["cues"]):
            try:
                v["cues"] = tr.punctuate(v["id"], v["cues"])
            except Exception as e:
                print(f"{v['id']}: punctuation failed ({str(e).splitlines()[0][:200]})", flush=True)
        spans = groups(v["cues"])
        lines = ["".join("".join(c["w"]) for c in v["cues"][a:b + 1]) for a, b in spans]
        try:
            english = tr.translate(v.get("t", ""), lines)
        except Exception as e:  # one bad video never stops the rest
            print(f"{v['id']}: translation failed ({str(e).splitlines()[0][:200]})", flush=True)
            continue
        english = [fix_leftover_chinese(en, v.get("dict", {})) if HAN.search(en) else en for en in english]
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

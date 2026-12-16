"""Watch feed: English translations for the subtitles.

Reads videos/<id>.json files in the feed data that have no translation yet, groups their subtitle
lines into sentences, and translates each video's sentences together (so each line has the rest
of the video as context) with a small instruction-following model on the GPU. Writes the result
into the same file as

  "sents": [{"a": first cue index, "b": last cue index, "en": "English"}]

The app shows a sentence's English under every subtitle line it covers.

Usage: python3 scripts/watch/translate.py <watch-data dir> [--minutes N]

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
MAX_GROUP_CHARS = 40

SYSTEM = (
    "You translate the subtitles of short Chinese videos into natural, simple English for a "
    "learner of Chinese. Keep the meaning of each line; keep names as they are (in pinyin if they "
    "are Chinese). Reply with exactly one numbered line for every numbered line you get, in the "
    "same order, and nothing else."
)


def groups(cues: list) -> list:
    """Cue index ranges that make up sentences: up to an end mark, or about 40 characters."""
    out, start, length = [], 0, 0
    for i, c in enumerate(cues):
        text = "".join(c["w"])
        length += len(text)
        if text and (text[-1] in END or length >= MAX_GROUP_CHARS) or i == len(cues) - 1:
            out.append((start, i))
            start, length = i + 1, 0
    return out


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

    def translate(self, title: str, lines: list) -> list:
        result = []
        # Long videos in parts, so the reply stays short enough to keep its numbering.
        for k in range(0, len(lines), 25):
            part = lines[k:k + 25]
            got = self.ask(title, part)
            # Anything the model skipped, one line at a time.
            for i, en in enumerate(got):
                if not en:
                    got[i] = self.ask(title, [part[i]])[0]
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
    vdir = os.path.join(data_dir, "videos")
    todo = []
    for name in sorted(os.listdir(vdir)) if os.path.isdir(vdir) else []:
        path = os.path.join(vdir, name)
        with open(path, encoding="utf-8") as f:
            v = json.load(f)
        if "sents" not in v and v.get("cues"):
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
        with open(path, "w", encoding="utf-8") as f:
            json.dump(v, f, ensure_ascii=False)
            f.write("\n")
        done += 1
    print(f"Translated {done} videos", flush=True)


if __name__ == "__main__":
    main()

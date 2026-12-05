#!/usr/bin/env python3
"""ElevenLabs Speech-to-Text for a local Ogg Opus voice note. Standard library only.

    python integration/transcribe/stt.py <file.opus> [--no-api]

API (checked against https://elevenlabs.io/docs/api-reference/speech-to-text/convert, Dec 2026):
    POST https://api.elevenlabs.io/v1/speech-to-text
    header xi-api-key, multipart/form-data with `file` and `model_id`
    response JSON: {language_code, language_probability, text, words: [...]}

If ELEVENLABS_API_KEY is missing (or the call fails) we fall back to the
organiser's transcript, if the pack has one, and label it
transcript_source="organiser_file" so it is never shown as our own transcription.

Raw API JSON is saved to integration/transcribe/out/ (never next to a pack file).
"""

from __future__ import annotations

import argparse
import difflib
import json
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from kk_common import INTEG_ROOT, PACK_ROOT, env, load_env, log, multipart, rel  # noqa: E402

TAG = "STT"
API_URL = "https://api.elevenlabs.io/v1/speech-to-text"
OUT_DIR = INTEG_ROOT / "transcribe" / "out"


def organiser_transcript(audio: Path) -> Path | None:
    """The pack keeps transcripts in this-week/<client>/transcripts/<stem>.txt."""
    try:
        parts = audio.resolve().relative_to(PACK_ROOT).parts
    except ValueError:
        return None
    if len(parts) >= 2 and parts[0] == "this-week":
        cand = PACK_ROOT / "this-week" / parts[1] / "transcripts" / f"{audio.stem}.txt"
        if cand.exists():
            return cand
    return None


def call_elevenlabs(audio: Path, api_key: str, model: str, language: str | None) -> dict:
    fields = {"model_id": model, "tag_audio_events": "false"}
    if language:
        fields["language_code"] = language
    ctype = "audio/ogg" if audio.suffix.lower() in (".opus", ".ogg", ".oga") else "application/octet-stream"
    body, content_type = multipart(fields, {"file": (audio.name, audio.read_bytes(), ctype)})
    req = urllib.request.Request(API_URL, data=body, method="POST")
    req.add_header("xi-api-key", api_key)
    req.add_header("Content-Type", content_type)
    req.add_header("Accept", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=180) as resp:
            return json.loads(resp.read())
    except urllib.error.HTTPError as exc:
        raise RuntimeError(f"ElevenLabs HTTP {exc.code}: {exc.read().decode('utf-8', 'replace')[:400]}") from exc


def transcribe(audio_path: str | Path, use_api: bool = True) -> dict:
    """Transcribe one file. Returns:
    {text, transcript_source: elevenlabs|organiser_file|none, raw_json, transcript_file, error}
    """
    load_env()
    audio = Path(audio_path)
    if not audio.is_absolute():
        audio = (Path.cwd() / audio) if (Path.cwd() / audio).exists() else PACK_ROOT / audio
    if not audio.exists():
        raise FileNotFoundError(audio)
    org = organiser_transcript(audio)
    result = {"text": None, "transcript_source": "none", "raw_json": None,
              "transcript_file": rel(org) if org else None, "error": None}

    api_key = env("ELEVENLABS_API_KEY")
    if use_api and api_key:
        try:
            data = call_elevenlabs(audio, api_key, env("ELEVENLABS_STT_MODEL", "scribe_v2"), env("ELEVENLABS_STT_LANGUAGE", "en"))
            OUT_DIR.mkdir(parents=True, exist_ok=True)
            raw = OUT_DIR / f"{audio.stem}.elevenlabs.json"
            raw.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
            result.update(text=(data.get("text") or "").strip(), transcript_source="elevenlabs", raw_json=rel(raw))
            log(TAG, f"ElevenLabs transcribed {audio.name} ({len(result['text'])} chars), raw JSON {rel(raw)}")
            return result
        except Exception as exc:  # network / API error: fall back, but say so
            result["error"] = str(exc)
            log(TAG, f"ElevenLabs failed: {exc}")
    elif use_api:
        result["error"] = "ELEVENLABS_API_KEY not set"
        log(TAG, "ELEVENLABS_API_KEY not set")

    if org:
        result.update(text=org.read_text(encoding="utf-8").strip(), transcript_source="organiser_file")
        log(TAG, f"FALLBACK: using organiser transcript {rel(org)} (not our transcription)")
    else:
        log(TAG, f"no transcript available for {audio.name}")
    return result


def words(text: str) -> list[str]:
    return re.findall(r"[a-z0-9']+", text.lower().replace("’", "'"))


def similarity(a: str, b: str) -> float:
    """Word-level similarity 0..1 (difflib ratio over normalised word lists)."""
    return difflib.SequenceMatcher(None, words(a), words(b)).ratio()


def main() -> int:
    ap = argparse.ArgumentParser(description="ElevenLabs STT for a local voice note")
    ap.add_argument("audio", help="path to an .opus/.ogg file")
    ap.add_argument("--no-api", action="store_true", help="skip ElevenLabs; use the organiser transcript")
    args = ap.parse_args()
    res = transcribe(args.audio, use_api=not args.no_api)
    print(f"transcript_source: {res['transcript_source']}")
    if res["error"]:
        print(f"note: {res['error']}")
    print(f"transcript:\n{res['text']}\n")
    if res["transcript_source"] == "elevenlabs" and res["transcript_file"]:
        org = (PACK_ROOT / res["transcript_file"]).read_text(encoding="utf-8")
        print(f"word-level similarity vs organiser transcript ({res['transcript_file']}): {similarity(res['text'], org):.1%}")
    elif res["transcript_source"] == "organiser_file":
        print("FELL BACK to the organiser transcript: no similarity check (this is not our transcription).")
    return 0 if res["text"] else 1


if __name__ == "__main__":
    sys.exit(main())

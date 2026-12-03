#!/usr/bin/env python3
"""List the subagents a Claude Code session spawned, from the records it keeps on disk.

Claude Code stores every subagent's transcript under
  ~/.claude/projects/<project>/<session>/subagents/agent-<id>.jsonl
with a `.meta.json` beside it (agent type, description, model, effort,
whether it finished). The desktop app's Background tasks pane shows an agent
only while it runs and for a short while after; these files stay (30 days by
default, `cleanupPeriodDays`). This tool reads them so you can see what each
JAO roster agent did after the fact.

    python tools/show_subagents.py                 # latest session of the current project
    python tools/show_subagents.py --session e7cd  # a session id prefix
    python tools/show_subagents.py --show ab5c     # the final report of one agent (id prefix)
    python tools/show_subagents.py --project C:/workspace/other

Only the standard library is used. Reads only; changes nothing.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")


def project_dir(cwd: Path) -> Path:
    """~/.claude/projects/<cwd with ':' and every separator written as '-'>, the way Claude Code names it
    (C:\\workspace\\Repo → C--workspace-Repo, /home/me/repo → -home-me-repo)."""
    name = re.sub(r"[:\\/]", "-", str(cwd.resolve()))
    return Path.home() / ".claude" / "projects" / name


def pick_session(pdir: Path, prefix: str | None) -> Path | None:
    sessions = sorted(pdir.glob("*.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True)
    for s in sessions:
        if not prefix or s.stem.startswith(prefix):
            return pdir / s.stem
    return None


def last_text(transcript: Path, role: str = "assistant", limit: int = 400) -> str:
    """The agent's final report, from its JSONL transcript.

    A subagent hands its report back through the `SubagentHandback` tool (its
    `message` argument); an agent that ended with plain text leaves a text
    block instead. The later of the two wins.
    """
    found = ""
    try:
        for line in transcript.open(encoding="utf-8"):
            try:
                row = json.loads(line)
            except json.JSONDecodeError:
                continue
            if row.get("type") != role:
                continue
            msg = row.get("message") or {}
            content = msg.get("content")
            if isinstance(content, str):
                found = content
            elif isinstance(content, list):
                for block in content:
                    if not isinstance(block, dict):
                        continue
                    if block.get("type") == "tool_use" and block.get("name") == "SubagentHandback":
                        message = (block.get("input") or {}).get("message")
                        if isinstance(message, str) and message.strip():
                            found = message
                    elif block.get("type") == "text" and block.get("text", "").strip():
                        found = block["text"]
    except OSError:
        return ""
    found = found.strip()
    return found if limit <= 0 or len(found) <= limit else found[:limit] + " …"


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--project", help="project folder (default: current directory)")
    p.add_argument("--session", help="session id prefix (default: most recent)")
    p.add_argument("--show", help="print the full final report of the agent whose id starts with this")
    p.add_argument("--all", action="store_true", help="include agents of every session of the project")
    args = p.parse_args()

    pdir = project_dir(Path(args.project or os.getcwd()))
    if not pdir.exists():
        print(f"no Claude Code records for this project: {pdir}")
        return 1
    session_dirs = [d for d in pdir.iterdir() if d.is_dir() and (d / "subagents").exists()] if args.all else []
    if not args.all:
        s = pick_session(pdir, args.session)
        if not s:
            print("no session found")
            return 1
        session_dirs = [s]

    rows = []
    for sdir in session_dirs:
        for meta_path in sorted((sdir / "subagents").glob("agent-*.meta.json"), key=lambda p: p.stat().st_mtime):
            agent_id = meta_path.name[len("agent-"):-len(".meta.json")]
            try:
                meta = json.loads(meta_path.read_text(encoding="utf-8"))
            except (OSError, json.JSONDecodeError):
                meta = {}
            transcript = meta_path.with_name(f"agent-{agent_id}.jsonl")
            rows.append({
                "session": sdir.name[:8], "id": agent_id, "meta": meta, "transcript": transcript,
                "when": time.strftime("%m-%d %H:%M", time.localtime(meta_path.stat().st_mtime)),
                "kb": round(transcript.stat().st_size / 1024) if transcript.exists() else 0,
            })

    if args.show:
        hit = [r for r in rows if r["id"].startswith(args.show)]
        if not hit:
            print("no agent with that id prefix")
            return 1
        r = hit[0]
        print(f"# {r['meta'].get('agentType', '?')} · {r['meta'].get('description', '')} · {r['meta'].get('model', '?')}/{r['meta'].get('effort', '?')}")
        print(f"# transcript: {r['transcript']}\n")
        print(last_text(r["transcript"], limit=0))
        return 0

    if not rows:
        print("no subagents recorded in this session")
        return 0
    print(f"{'when':<12} {'id':<18} {'type':<28} {'model/effort':<14} {'done':<5} {'size':>6}  description")
    for r in rows:
        m = r["meta"]
        print(f"{r['when']:<12} {r['id']:<18} {str(m.get('agentType', '?'))[:28]:<28} {str(m.get('model', '?')) + '/' + str(m.get('effort', '-')):<14} {'yes' if m.get('finished') else 'no':<5} {str(r['kb']) + 'K':>6}  {m.get('description', '')}")
    print("\nlast words of each agent:")
    for r in rows:
        print(f"- {r['id'][:8]} ({r['meta'].get('agentType', '?')}): {last_text(r['transcript'], limit=160) or '(no text)'}")
    print(f"\nrecords: {session_dirs[0] / 'subagents' if len(session_dirs) == 1 else pdir}")
    print("full report of one agent: python tools/show_subagents.py --show <id prefix>")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

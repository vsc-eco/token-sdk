#!/usr/bin/env python3
"""Turn sweep.sh's TSVs into packages/core/src/codes/manifest.generated.ts.

One manifest entry per distinct code CID, newest commit first, carrying the
newest commit that builds to it and how many consecutive commits share it.
Commits that touch only tests, docs or CI leave the wasm byte-identical, so a
run of them collapses into one entry — which is also what the chain sees.

  write-manifest.py cache/*.tsv            # -> the default output path
  write-manifest.py --out other.ts in.tsv
"""
import argparse
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
DEFAULT_OUT = os.path.join(
    HERE, "..", "..", "packages", "core", "src", "codes", "manifest.generated.ts"
)


def parse(path):
    """-> (meta dict, [row dict]) with rows newest-first, failures dropped."""
    meta = {}
    rows = []
    with open(path) as fh:
        for line in fh:
            line = line.rstrip("\n")
            if not line or line == "DONE":
                continue
            if line.startswith("#"):
                for pair in line[1:].split("\t"):
                    if "=" in pair:
                        k, v = pair.split("=", 1)
                        meta[k.strip()] = v.strip()
                continue
            parts = line.split("\t")
            if len(parts) < 6 or parts[1] == "BUILD_FAILED":
                continue
            sha, cid, size, _sha256, date, subject = parts[:6]
            rows.append(
                {
                    "commit": sha,
                    "cid": cid,
                    "size": int(size),
                    "date": date,
                    "subject": subject,
                }
            )
    for key in ("repo", "branch", "tag", "toolchain"):
        if key not in meta:
            sys.exit(f"{path}: header is missing {key}= — re-run sweep.sh")
    return meta, rows


def collapse(meta, rows):
    """Group the newest-first rows into one entry per CID run."""
    out = []
    for row in rows:
        if out and out[-1]["cid"] == row["cid"]:
            out[-1]["commits"] += 1
            continue
        out.append(
            {
                "cid": row["cid"],
                "repo": meta["repo"],
                "branch": meta["branch"],
                "commit": row["commit"],
                "date": row["date"],
                "subject": row["subject"],
                "commits": 1,
                "size": row["size"],
                "tag": meta["tag"],
                "toolchain": meta["toolchain"],
            }
        )
    # A CID can also reappear after an intervening change (a commit reverted,
    # then re-applied). Keep only the newest occurrence: the manifest is a
    # CID -> provenance map and the newest commit is the useful answer.
    seen = set()
    deduped = []
    for entry in out:
        if entry["cid"] in seen:
            continue
        seen.add(entry["cid"])
        deduped.append(entry)
    return deduped


def ts_string(value):
    return "'" + str(value).replace("\\", "\\\\").replace("'", "\\'") + "'"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("tsv", nargs="+")
    ap.add_argument("--out", default=DEFAULT_OUT)
    args = ap.parse_args()

    entries = []
    sources = []
    for path in args.tsv:
        meta, rows = parse(path)
        if not rows:
            sys.exit(f"{path}: no successful builds in it")
        collapsed = collapse(meta, rows)
        entries.extend(collapsed)
        sources.append(
            f" *   {meta['repo']}@{meta['branch']} ({meta['tag']}): "
            f"{len(rows)} commits, {len(collapsed)} distinct builds, "
            f"newest {collapsed[0]['commit'][:8]} ({collapsed[0]['date']})"
        )

    lines = [
        "// GENERATED FILE — do not edit by hand.",
        "//",
        "// Written by scripts/code-manifest/write-manifest.py from builds made with",
        "// the Magi deployer's pinned toolchain. To refresh it after a contract repo",
        "// gains commits, see scripts/code-manifest/README.md.",
        "",
        "import type { KnownContractCode } from './index.js';",
        "",
        "/**",
        " * Every published build of our contract repos, newest first per repo.",
        " *",
        "\n".join(sources),
        " */",
        "export const KNOWN_CONTRACT_CODES: readonly KnownContractCode[] = [",
    ]
    for e in entries:
        lines.append("\t{")
        lines.append(f"\t\tcid: {ts_string(e['cid'])},")
        lines.append(f"\t\trepo: {ts_string(e['repo'])},")
        lines.append(f"\t\tbranch: {ts_string(e['branch'])},")
        lines.append(f"\t\tcommit: {ts_string(e['commit'])},")
        lines.append(f"\t\tdate: {ts_string(e['date'])},")
        lines.append(f"\t\tsubject: {ts_string(e['subject'])},")
        lines.append(f"\t\tcommits: {e['commits']},")
        lines.append(f"\t\tsize: {e['size']},")
        lines.append(f"\t\ttag: {ts_string(e['tag'])},")
        lines.append(f"\t\ttoolchain: {ts_string(e['toolchain'])}")
        lines.append("\t},")
    lines.append("];")
    lines.append("")
    lines.append("/** When this manifest was last regenerated. */")
    lines.append(
        f"export const CODE_MANIFEST_GENERATED_AT = {ts_string(os.environ.get('MANIFEST_DATE', ''))};"
    )
    lines.append("")

    out = os.path.abspath(args.out)
    with open(out, "w") as fh:
        fh.write("\n".join(lines))
    print(f"wrote {len(entries)} entries to {out}")


if __name__ == "__main__":
    main()

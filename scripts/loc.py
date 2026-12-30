"""Count lines of code in files tracked by git."""

import argparse
import hashlib
import io
import itertools
import json
import re
import subprocess
import sys
import tokenize
from collections import Counter, defaultdict
from difflib import SequenceMatcher
from pathlib import Path
from typing import NamedTuple

BLOCK_COMMENT = r"/\*[\s\S]*?(?:\*/|\Z)"

# Strings are matched along with comments so that comment markers inside them are kept.
C_STYLE = re.compile(
    rf"(?P<comment>//.*|{BLOCK_COMMENT})"
    r'|(?:@\$?|\$@)"(?:""|[^"])*"'  # C# verbatim string
    r'|(?P<quotes>"{3,})[\s\S]*?(?P=quotes)'
    r'|"(?:\\.|[^"\\\n])*"'
    r"|'(?:\\.|[^'\\\n])*'"
    r"|`(?:\\[\s\S]|[^`\\])*`"
)
CSS_STYLE = re.compile(rf"(?P<comment>{BLOCK_COMMENT})")
XML_STYLE = re.compile(r"(?P<comment><!--[\s\S]*?(?:-->|\Z))")
HASH_STYLE = re.compile(r"(?P<comment>^[ \t]*#.*)", re.M)
POWERSHELL_STYLE = re.compile(r"(?P<comment><#[\s\S]*?(?:#>|\Z)|^[ \t]*#.*)", re.M)
SQL_STYLE = re.compile(rf"(?P<comment>{BLOCK_COMMENT}|^[ \t]*--.*)", re.M)
LUA_STYLE = re.compile(
    r"(?P<comment>--\[(?P<level>=*)\[[\s\S]*?(?:\](?P=level)\]|\Z)|^[ \t]*--.*)", re.M
)
BATCH_STYLE = re.compile(r"(?P<comment>^[ \t]*@?(?:rem\b|::).*)", re.M | re.I)

# Language: comment style, then extensions and full file names.
LANGUAGES = {
    "Batch": (BATCH_STYLE, ".bat .cmd"),
    "C": (C_STYLE, ".c"),
    "C#": (C_STYLE, ".cs .csx"),
    "C++": (C_STYLE, ".cpp .cc .cxx .hpp .hh .hxx .inl"),
    "C/C++ header": (C_STYLE, ".h"),
    "CMake": (HASH_STYLE, ".cmake CMakeLists.txt"),
    "CSS": (CSS_STYLE, ".css"),
    "Dart": (C_STYLE, ".dart"),
    "Dockerfile": (HASH_STYLE, "Dockerfile"),
    "GLSL": (C_STYLE, ".glsl .vert .frag .geom .comp"),
    "Go": (C_STYLE, ".go"),
    "HLSL": (C_STYLE, ".fx .fxh .hlsl .hlsli"),
    "HTML": (XML_STYLE, ".html .htm"),
    "Java": (C_STYLE, ".java"),
    "JavaScript": (C_STYLE, ".js .mjs .cjs .jsx"),
    "Kotlin": (C_STYLE, ".kt .kts"),
    "Lua": (LUA_STYLE, ".lua"),
    "Makefile": (HASH_STYLE, ".mk Makefile"),
    "MSBuild": (XML_STYLE, ".csproj .vcxproj .fsproj .props .targets"),
    "PowerShell": (POWERSHELL_STYLE, ".ps1 .psm1 .psd1"),
    "Python": (HASH_STYLE, ".py .pyw"),
    "R": (HASH_STYLE, ".r"),
    "Ruby": (HASH_STYLE, ".rb"),
    "Rust": (C_STYLE, ".rs"),
    "SCSS": (C_STYLE, ".scss"),
    "Shell": (HASH_STYLE, ".sh .bash"),
    "SQL": (SQL_STYLE, ".sql"),
    "Svelte": (XML_STYLE, ".svelte"),
    "Swift": (C_STYLE, ".swift"),
    "TypeScript": (C_STYLE, ".ts .mts .cts .tsx"),
    "Verilog": (C_STYLE, ".v .sv .vh .svh"),
    "Vue": (XML_STYLE, ".vue"),
    "XAML": (XML_STYLE, ".xaml"),
    "YAML": (HASH_STYLE, ".yml .yaml"),
}
LANGUAGE_BY_NAME = {
    name.lower(): language
    for language, (_, names) in LANGUAGES.items()
    for name in names.split()
}


class SourceFile(NamedTuple):
    root: str
    path: str
    language: str
    total: int
    nonblank: int
    code: list[str]
    digest: bytes


def tracked_files(root, excludes):
    command = ["git", "-C", root, "ls-files", "-z", "--", "."]
    command += [f":(exclude){pattern}" for pattern in excludes]
    result = subprocess.run(command, capture_output=True)
    if result.returncode:
        sys.exit(result.stderr.decode(errors="replace").strip())
    # Unmerged files are listed once per stage.
    return sorted(set(result.stdout.decode().split("\0")) - {""})


def decode(data):
    if data.startswith((b"\xff\xfe", b"\xfe\xff")):
        text = data.decode("utf-16", errors="replace")
    else:
        text = data.decode("utf-8-sig", errors="replace")
    return text.replace("\r\n", "\n").replace("\r", "\n")


def python_code_lines(text):
    """Return code lines with docstrings and other bare strings left out."""
    layout = {tokenize.NEWLINE, tokenize.INDENT, tokenize.DEDENT}
    ignored = layout | {tokenize.COMMENT, tokenize.NL, tokenize.ENDMARKER}
    tokens = list(tokenize.generate_tokens(io.StringIO(text).readline))
    numbers = set()
    statement_start = True
    for token, following in itertools.pairwise(tokens):
        if token.type in ignored:
            statement_start = statement_start or token.type in layout
            continue
        bare_string = (
            statement_start
            and token.type == tokenize.STRING
            and following.type in (tokenize.NEWLINE, tokenize.COMMENT)
        )
        statement_start = False
        if not bare_string:
            numbers.update(range(token.start[0], token.end[0] + 1))
    lines = text.split("\n")
    return [lines[number - 1].strip() for number in sorted(numbers) if lines[number - 1].strip()]


def code_lines(text, language):
    if language == "Python":
        try:
            return python_code_lines(text)
        except (tokenize.TokenError, SyntaxError):
            pass  # Python 2 or invalid source; only # comments are left out.

    def blank_comment(match):
        if match["comment"] is None:
            return match[0]
        return "\n" * match[0].count("\n")

    stripped = LANGUAGES[language][0].sub(blank_comment, text)
    return [line.strip() for line in stripped.split("\n") if line.strip()]


def read_files(root, label, excludes):
    """Return counted files, and a Counter of skipped files by extension."""
    files, skipped = [], Counter()
    for path in tracked_files(root, excludes):
        full_path = Path(root, path)
        if not full_path.is_file():  # Submodule, or deleted from working tree.
            continue
        extension = full_path.suffix.lower()
        language = LANGUAGE_BY_NAME.get(full_path.name.lower()) or LANGUAGE_BY_NAME.get(extension)
        data = full_path.read_bytes() if language else b""
        utf16 = data.startswith((b"\xff\xfe", b"\xfe\xff"))
        if not language or (b"\0" in data and not utf16):
            skipped[extension or full_path.name] += 1
            continue
        text = decode(data)
        lines = text.removesuffix("\n").split("\n") if text else []
        files.append(
            SourceFile(
                root=label,
                path=path,
                language=language,
                total=len(lines),
                nonblank=sum(1 for line in lines if line.strip()),
                code=code_lines(text, language),
                digest=hashlib.sha256(text.encode()).digest(),
            )
        )
    return files, skipped


def summarize(files):
    return {
        "files": len(files),
        "code": sum(len(file.code) for file in files),
        "nonblank": sum(file.nonblank for file in files),
        "total": sum(file.total for file in files),
    }


def summarize_by(files, field):
    groups = defaultdict(list)
    for file in files:
        groups[getattr(file, field)].append(file)
    summaries = {name: summarize(group) for name, group in groups.items()}
    return dict(sorted(summaries.items(), key=lambda item: -item[1]["code"]))


def find_identical(files):
    """Summarize extra copies of files with the same text."""
    seen, copies = set(), []
    for file in files:
        if file.code and file.digest in seen:
            copies.append(file)
        seen.add(file.digest)
    return summarize(copies)


def find_overlap(files, labels):
    """Compare files at the same relative path in each pair of directories."""
    by_root = {label: {} for label in labels}
    for file in files:
        by_root[file.root][file.path] = file.code
    pairs = []
    for first, second in itertools.combinations(labels, 2):
        shared = by_root[first].keys() & by_root[second].keys()
        matching = 0
        for path in shared:
            matcher = SequenceMatcher(None, by_root[first][path], by_root[second][path], False)
            matching += sum(block.size for block in matcher.get_matching_blocks())
        pairs.append({"paths": [first, second], "files": len(shared), "code": matching})
    return pairs


def print_table(heading, rows, total=None):
    columns = ["files", "code", "nonblank", "total"]
    rows = list(rows.items()) + ([("Total", total)] if total else [])
    width = max(len(heading), *(len(name) for name, _ in rows))
    print(heading.ljust(width) + "".join(column.rjust(11) for column in columns))
    for name, counts in rows:
        print(name.ljust(width) + "".join(f"{counts[column]:11,}" for column in columns))
    print()


def print_report(report):
    if len(report["paths"]) > 1:
        print_table("Path", report["paths"], report["total"])
    print_table("Language", report["languages"], report["total"])
    if report.get("largest"):
        print("Largest files")
        for file in report["largest"]:
            print(f"{file['code']:11,}  {file['path']}")
        print()
    for pair in report.get("overlap", []):
        first, second = pair["paths"]
        print(
            f"Overlap of {first} and {second}: "
            f"{pair['code']:,} matching code lines in {pair['files']:,} files at the same paths"
        )
    copies = report["identical"]
    if copies["files"]:
        print(f"Identical copies in total: {copies['files']:,} files, {copies['code']:,} code lines")
    if report["skipped"]:
        skipped = ", ".join(f"{name} ({count:,})" for name, count in report["skipped"].items())
        print(f"Not counted: {skipped}")


def parse_arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "paths", nargs="*", default=["."], metavar="path",
        help="git repo or directory inside one; default is current directory",
    )
    parser.add_argument(
        "-x", "--exclude", action="append", default=[], metavar="PATTERN",
        help="leave out a directory or git pathspec, such as vendor or *.min.js; can be repeated",
    )
    parser.add_argument(
        "-l", "--largest", type=int, default=0, metavar="N", help="list N files with most code"
    )
    parser.add_argument(
        "-o", "--overlap", action="store_true",
        help="compare files at same relative path in each pair of paths",
    )
    parser.add_argument("--json", action="store_true", help="print report as JSON")
    return parser.parse_args()


def main():
    sys.stdout.reconfigure(encoding="utf-8")
    arguments = parse_arguments()
    roots = list(dict.fromkeys(Path(path).resolve() for path in arguments.paths))
    names = Counter(root.name for root in roots)
    labels = [root.name if names[root.name] == 1 else root.as_posix() for root in roots]

    files, skipped = [], Counter()
    for root, label in zip(roots, labels):
        root_files, root_skipped = read_files(str(root), label, arguments.exclude)
        files += root_files
        skipped += root_skipped

    report = {
        "total": summarize(files),
        "paths": {label: summarize([f for f in files if f.root == label]) for label in labels},
        "languages": summarize_by(files, "language"),
        "identical": find_identical(files),
        "skipped": dict(skipped.most_common()),
    }
    if arguments.largest > 0:
        largest = sorted(files, key=lambda file: -len(file.code))[: arguments.largest]
        report["largest"] = [
            {"path": f"{file.root}/{file.path}", "code": len(file.code)} for file in largest
        ]
    if arguments.overlap:
        report["overlap"] = find_overlap(files, labels)

    if arguments.json:
        print(json.dumps(report, indent=2, ensure_ascii=False))
    else:
        print_report(report)


if __name__ == "__main__":
    main()

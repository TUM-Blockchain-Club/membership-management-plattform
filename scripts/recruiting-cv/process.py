"""Convert one CV in a disposable, offline worker. Exit 2 means bad input."""
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from xml.etree import ElementTree
from zipfile import BadZipFile, ZipFile

import pymupdf as pdf


class InvalidCV(Exception):
    pass


def validate_docx(source):
    try:
        with ZipFile(source) as package:
            parts = package.infolist()
            if len(parts) > 1500 or sum(p.file_size for p in parts) > 64 * 1024**2:
                raise InvalidCV()
            if len(set(package.namelist())) != len(parts) or any(
                p.flag_bits & 1 or p.filename.lower().endswith("vbaproject.bin")
                for p in parts
            ):
                raise InvalidCV()
            types = ElementTree.fromstring(package.read("[Content_Types].xml"))
            if not any(
                part.get("PartName") == "/word/document.xml"
                and part.get("ContentType") == "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"
                for part in types
            ):
                raise InvalidCV()
            document = ElementTree.fromstring(package.read("word/document.xml"))
            if not document.tag.endswith("}document"):
                raise InvalidCV()
    except (BadZipFile, KeyError, ElementTree.ParseError, NotImplementedError) as exc:
        raise InvalidCV() from exc


def convert(source, folder):
    validate_docx(source)
    subprocess.run([
        "soffice", "-env:UserInstallation=" + (folder / "profile").as_uri(),
        "--headless", "--norestore", "--convert-to", "pdf:writer_pdf_Export",
        "--outdir", str(folder), str(source),
    ], check=True, timeout=20, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    result = folder / (source.stem + ".pdf")
    if not result.is_file():
        raise InvalidCV()
    return result


def compress(source):
    original = source.read_bytes()
    if not original.startswith(b"%PDF-"):
        raise InvalidCV()
    try:
        with pdf.open(stream=original, filetype="pdf") as doc:
            if not doc.is_pdf or doc.needs_pass or not len(doc):
                raise InvalidCV()
            # Read every page. Never flatten text, links or accessibility information.
            text = [page.get_text() for page in doc]
            if doc.get_sigflags() > 0:
                return original  # Rewriting would break a digital signature.
            doc.rewrite_images(dpi_threshold=165, dpi_target=144, quality=80)
            candidate = doc.tobytes(garbage=4, deflate=True, deflate_images=True,
                                    deflate_fonts=True, use_objstms=1)
        if len(candidate) >= len(original):
            return original
        with pdf.open(stream=candidate, filetype="pdf") as check:
            return candidate if [page.get_text() for page in check] == text else original
    except pdf.FileDataError as exc:
        raise InvalidCV() from exc


def process(source):
    with TemporaryDirectory() as temp:
        if source.suffix == ".docx":
            source = convert(source, Path(temp))
        if source.suffix != ".pdf":
            raise InvalidCV()
        result = compress(source)
        if len(result) > 5 * 1024**2:
            raise InvalidCV()
        return result


if __name__ == "__main__":
    try:
        Path("output.pdf").write_bytes(process(Path(sys.argv[1])))
    except InvalidCV:
        sys.exit(2)

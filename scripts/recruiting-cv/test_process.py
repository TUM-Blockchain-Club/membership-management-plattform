"""Run with Python and LibreOffice in the offline CV worker. Synthetic content only."""
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from process import InvalidCV, pdf, process


class ProcessingTests(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)

    def test_compression_preserves_text_and_pages(self):
        source = self.folder / "test.pdf"
        with pdf.open() as doc:
            page = doc.new_page()
            page.insert_text((50, 50), "Sample CV")
            pix = pdf.Pixmap(pdf.csRGB, (0, 0, 800, 800), False)
            pix.clear_with(123)
            page.insert_image((100, 100, 200, 200), pixmap=pix)
            doc.new_page()
            doc.save(source)
        result = process(source)
        self.assertLess(len(result), source.stat().st_size)
        with pdf.open(stream=result, filetype="pdf") as check:
            self.assertEqual(len(check), 2)
            self.assertIn("Sample CV", check[0].get_text())

    def test_word(self):
        source = self.folder / "input.docx"
        with ZipFile(source, "w") as z:
            z.writestr("[Content_Types].xml", '''
                <Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
                  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
                  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
                </Types>''')
            z.writestr("_rels/.rels", '''
                <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
                  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
                </Relationships>''')
            z.writestr("word/document.xml", '''
                <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
                  <w:body><w:p><w:r><w:t>Candidate CV</w:t></w:r></w:p></w:body>
                </w:document>''')
        with pdf.open(stream=process(source), filetype="pdf") as doc:
            self.assertIn("Candidate CV", doc[0].get_text())
        with ZipFile(source, "a") as z:
            z.writestr("word/vbaProject.bin", b"invalid")
        with self.assertRaises(InvalidCV):
            process(source)

    def test_invalid_files(self):
        for name in ("fake.docx", "fake.pdf", "fake.doc"):
            source = self.folder / name
            source.write_bytes(b"%PDF-plain text")
            with self.assertRaises(InvalidCV):
                process(source)


if __name__ == "__main__":
    unittest.main()

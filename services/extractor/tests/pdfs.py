"""Hand-built PDFs for the extractor tests, with a correct xref so any reader opens them."""


def pdf(text: str, size: int = 9, invisible: bool = False, width: int = 80, top: int = 780) -> bytes:
    """A one-page PDF whose only content is `text`.

    `invisible` draws it in text render mode 3: present to text extraction, absent from
    the rendered page, which is how an OCR layer (or a garbled one) sits over a scan.
    """
    lines = "\n".join(f"({text[i:i + width]}) Tj T*" for i in range(0, len(text), width))
    stream = f"BT /F1 {size} Tf {3 if invisible else 0} Tr {size + 2} TL 30 {top} Td\n{lines}\nET"
    objects = [
        "<< /Type /Catalog /Pages 2 0 R >>",
        "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
        f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream",
        "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out, offsets = "%PDF-1.4\n", []
    for index, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{index} 0 obj\n{body}\nendobj\n"
    xref = len(out)
    out += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n" + "".join(f"{o:010d} 00000 n \n" for o in offsets)
    out += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n"
    return out.encode()


def merge(*documents: bytes) -> bytes:
    """One PDF whose pages are the pages of `documents`, in order."""
    import io

    from pypdf import PdfReader, PdfWriter

    writer = PdfWriter()
    for document in documents:
        for page in PdfReader(io.BytesIO(document)).pages:
            writer.add_page(page)
    out = io.BytesIO()
    writer.write(out)
    return out.getvalue()

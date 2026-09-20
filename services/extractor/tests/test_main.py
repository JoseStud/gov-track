from app.main import parse_vtt


def test_parse_vtt_removes_timing_tags_and_duplicates() -> None:
    raw = """WEBVTT

00:00:00.000 --> 00:00:02.000
<c>Buenos días</c>

00:00:02.000 --> 00:00:04.000
<c>Buenos días</c>

00:00:04.000 --> 00:00:06.000
Se abre la sesión &amp; inicia el orden del día.
"""
    assert parse_vtt(raw) == "Buenos días\nSe abre la sesión & inicia el orden del día."


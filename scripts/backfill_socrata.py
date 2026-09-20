#!/usr/bin/env python3
"""One-time historical backfill for Cartagena agreement projects (2ajc-ca5x)."""

from __future__ import annotations

import argparse
import json
import os
import re
import unicodedata
import urllib.parse
import urllib.request
from datetime import date, datetime
from typing import Any

import psycopg

DATASET_URL = "https://www.datos.gov.co/resource/2ajc-ca5x.json"
BODY_ID = "60f1f280-0d6e-4bd8-bc82-5098c27c65ad"


def fold(value: str) -> str:
    return "".join(
        character for character in unicodedata.normalize("NFD", value.lower())
        if unicodedata.category(character) != "Mn"
    )


def pick(row: dict[str, Any], *needles: str) -> Any | None:
    normalized = {fold(key).replace("_", " "): value for key, value in row.items()}
    for needle in needles:
        for key, value in normalized.items():
            if fold(needle) in key and value not in (None, ""):
                return value
    return None


def parse_date(value: Any) -> date | None:
    if not value:
        return None
    text = str(value).strip()
    for candidate in (text[:10], text):
        try:
            return datetime.fromisoformat(candidate.replace("Z", "+00:00")).date()
        except ValueError:
            continue
    for fmt in ("%d/%m/%Y", "%m/%d/%Y", "%Y"):
        try:
            return datetime.strptime(text, fmt).date()
        except ValueError:
            continue
    return None


def normalize_number(row: dict[str, Any]) -> str | None:
    raw = pick(row, "numero del proyecto", "numero proyecto", "numero", "proyecto de acuerdo")
    if raw is None:
        return None
    text = fold(str(raw)).upper()
    year_value = pick(row, "vigencia", "ano", "year", "fecha")
    year_match = re.search(r"20\d{2}", str(raw)) or re.search(r"20\d{2}", str(year_value or ""))
    number_match = re.search(r"\d{1,4}", text)
    if not number_match:
        return None
    year = year_match.group(0) if year_match else "HIST"
    return f"PA-{int(number_match.group(0)):03d}-{year}"


def fetch_rows(limit: int, user_agent: str) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    page_size = min(1000, limit)
    for offset in range(0, limit, page_size):
        query = urllib.parse.urlencode({"$limit": page_size, "$offset": offset})
        request = urllib.request.Request(f"{DATASET_URL}?{query}", headers={"User-Agent": user_agent})
        with urllib.request.urlopen(request, timeout=60) as response:
            page = json.load(response)
        rows.extend(page)
        if len(page) < page_size:
            break
    return rows[:limit]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database-url", default=os.getenv("PUBLIC_DATABASE_URL") or os.getenv("DATABASE_URL"))
    parser.add_argument("--limit", type=int, default=10_000)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    if not args.database_url and not args.dry_run:
        parser.error("--database-url or PUBLIC_DATABASE_URL is required")

    rows = fetch_rows(args.limit, os.getenv("APP_USER_AGENT", "CongresoWatch/0.1"))
    normalized = []
    for row in rows:
        numero = normalize_number(row)
        if not numero:
            continue
        movement_date = parse_date(pick(row, "fecha", "radicacion")) or date(1970, 1, 1)
        normalized.append({
            "numero": numero,
            "titulo": pick(row, "titulo", "objeto", "descripcion"),
            "autor": pick(row, "autor", "ponente", "iniciativa"),
            "estado": pick(row, "estado", "tramite") or "registro histórico",
            "movement_date": movement_date,
            "source": row,
        })

    if args.dry_run:
        print(json.dumps({"downloaded": len(rows), "recognized": len(normalized), "sample": normalized[:3]}, default=str, ensure_ascii=False, indent=2))
        return

    with psycopg.connect(args.database_url) as connection:
        with connection.cursor() as cursor:
            for item in normalized:
                cursor.execute(
                    """
                    INSERT INTO bills (body_id, numero, titulo, autor, estado, first_seen_at, last_movement_at, metadata)
                    VALUES (%s::uuid, %s, %s, %s, %s, %s, %s, jsonb_build_object('socrata_backfill', true, 'source_row', %s::jsonb))
                    ON CONFLICT (body_id, numero) DO UPDATE SET
                      titulo = coalesce(bills.titulo, EXCLUDED.titulo),
                      autor = coalesce(bills.autor, EXCLUDED.autor),
                      metadata = bills.metadata || EXCLUDED.metadata
                    """,
                    (BODY_ID, item["numero"], item["titulo"], item["autor"], item["estado"], item["movement_date"], item["movement_date"], json.dumps(item["source"])),
                )
        connection.commit()
    print(f"Backfill complete: {len(normalized)} projects recognized from {len(rows)} rows")


if __name__ == "__main__":
    main()


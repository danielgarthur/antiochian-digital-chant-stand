#!/usr/bin/env python3
"""Decide whether the live site needs a rebuild because late services were posted.

The archdiocese often posts a month's services only a day or two before the
month starts, so the Saturday build can miss the end of its range. Every
Saturday and Sunday has services, so an empty upcoming weekend day on the live
site means services are probably still missing. Only then is the API asked
about every date in the deployed range; if it lists PDFs the live site does not
have, the same range is rebuilt.

Writes rebuild, start and end to $GITHUB_OUTPUT when it is set.
"""

from __future__ import annotations

import argparse
import os
import sys
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

import requests

from build_library import antiochian_access_token, dates_between, liturgical_texts

SITE_TIMEZONE = ZoneInfo("America/Chicago")
SATURDAY, SUNDAY = 5, 6


def default_range(today: date) -> tuple[date, date]:
    """The range the scheduled deploy builds: the latest Saturday to the Sunday after next."""
    start = today - timedelta(days=(today.weekday() - SATURDAY) % 7)
    return start, start + timedelta(days=8)


def deployed_range(music: dict, today: date) -> tuple[date, date]:
    recorded = music.get("range")
    if isinstance(recorded, dict):
        try:
            return date.fromisoformat(recorded["start"]), date.fromisoformat(recorded["end"])
        except (KeyError, TypeError, ValueError):
            pass
    # Sites built before the range was recorded used the default range.
    return default_range(today)


def empty_upcoming_weekend_days(
    music: dict, start: date, end: date, today: date
) -> list[date]:
    """Weekend days from today on, within the range, that have no services."""
    dates_with_services = {
        service.get("date") for service in music.get("services", []) if service.get("date")
    }
    return [
        day
        for day in dates_between(max(start, today), end)
        if day.weekday() in (SATURDAY, SUNDAY) and day.isoformat() not in dates_with_services
    ]


def known_source_urls(music: dict, report: dict) -> set[str]:
    """Source URLs the live site already has, or already tried and failed to download."""
    urls = {
        service["sourceUrl"] for service in music.get("services", []) if service.get("sourceUrl")
    }
    urls.update(
        missing["url"]
        for missing in report.get("missingFiles", [])
        if missing.get("kind") == "service" and missing.get("url")
    )
    return urls


def fetch_json(session: requests.Session, url: str, required: bool) -> dict:
    # The query string avoids GitHub Pages' cached copy right after a deploy.
    response = session.get(url, params={"t": datetime.now().timestamp()}, timeout=30)
    if response.status_code == 404 and not required:
        return {}
    response.raise_for_status()
    payload = response.json()
    if not isinstance(payload, dict):
        raise ValueError(f"{url} did not contain a JSON object")
    return payload


def write_outputs(rebuild: bool, start: date, end: date) -> None:
    output_path = os.environ.get("GITHUB_OUTPUT")
    if not output_path:
        return
    with open(output_path, "a", encoding="utf-8") as output:
        output.write(f"rebuild={'true' if rebuild else 'false'}\n")
        output.write(f"start={start.isoformat()}\n")
        output.write(f"end={end.isoformat()}\n")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--site-url", required=True, help="base URL of the live site")
    parser.add_argument(
        "--today",
        type=date.fromisoformat,
        default=datetime.now(SITE_TIMEZONE).date(),
        help="treat this date as today (YYYY-MM-DD)",
    )
    args = parser.parse_args()
    site_url = args.site_url.rstrip("/")

    session = requests.Session()
    session.headers["User-Agent"] = "antiochian-chant-library/1.0"
    music = fetch_json(session, f"{site_url}/data/music.json", required=True)
    start, end = deployed_range(music, args.today)
    print(f"Live site covers {start} to {end}")

    empty_days = empty_upcoming_weekend_days(music, start, end, args.today)
    if not empty_days:
        print("Every upcoming weekend day has services; nothing to check.")
        write_outputs(False, start, end)
        return
    print("Weekend days without services: " + ", ".join(day.isoformat() for day in empty_days))

    report = fetch_json(session, f"{site_url}/data/build-report.json", required=False)
    known = known_source_urls(music, report)
    token = antiochian_access_token(session)
    new_services = []
    for day in dates_between(start, end):
        for service in liturgical_texts(session, token, day):
            if service["url"] not in known:
                new_services.append((day, service))

    for day, service in new_services:
        print(f"New on the API: {day} {service['label']} {service['url']}")
    if new_services:
        print(f"Rebuilding {start} to {end}")
    else:
        print("The API has nothing the live site lacks yet.")
    write_outputs(bool(new_services), start, end)


if __name__ == "__main__":
    try:
        main()
    except (requests.RequestException, ValueError) as error:
        print(f"Could not check for new services: {error}", file=sys.stderr)
        sys.exit(1)

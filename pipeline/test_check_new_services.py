import unittest
from datetime import date
from unittest.mock import MagicMock, patch

import check_new_services
import build_library


def music(*dates, range_=None, source_urls=()):
    services = [{"date": day, "type": "READ", "label": "Liturgy"} for day in dates]
    for service, url in zip(services, source_urls):
        service["sourceUrl"] = url
    payload = {"services": services}
    if range_:
        payload["range"] = {"start": range_[0], "end": range_[1]}
    return payload


class DeployedRangeTests(unittest.TestCase):
    def test_uses_recorded_range(self):
        self.assertEqual(
            check_new_services.deployed_range(
                music(range_=("2026-11-28", "2026-12-06")), date(2026, 12, 1)
            ),
            (date(2026, 11, 28), date(2026, 12, 6)),
        )

    def test_falls_back_to_scheduled_range(self):
        # Tuesday Dec 1 belongs to the range built on Saturday Nov 28.
        self.assertEqual(
            check_new_services.deployed_range(music(), date(2026, 12, 1)),
            (date(2026, 11, 28), date(2026, 12, 6)),
        )
        # On a Saturday the scheduled range starts that day.
        self.assertEqual(
            check_new_services.default_range(date(2026, 12, 5)),
            (date(2026, 12, 5), date(2026, 12, 13)),
        )


class EmptyWeekendTests(unittest.TestCase):
    def test_nov_28_build_flags_the_unposted_weekend(self):
        # What the Saturday Nov 28 build actually published.
        live = music("2026-11-28", "2026-11-29", "2026-11-30")
        self.assertEqual(
            check_new_services.empty_upcoming_weekend_days(
                live, date(2026, 11, 28), date(2026, 12, 6), date(2026, 11, 29)
            ),
            [date(2026, 12, 5), date(2026, 12, 6)],
        )

    def test_empty_weekdays_do_not_open_the_gate(self):
        live = music("2026-11-28", "2026-11-29", "2026-12-05", "2026-12-06")
        self.assertEqual(
            check_new_services.empty_upcoming_weekend_days(
                live, date(2026, 11, 28), date(2026, 12, 6), date(2026, 11, 30)
            ),
            [],
        )

    def test_past_weekend_days_are_ignored(self):
        live = music("2026-12-05", "2026-12-06")
        self.assertEqual(
            check_new_services.empty_upcoming_weekend_days(
                live, date(2026, 11, 28), date(2026, 12, 6), date(2026, 12, 1)
            ),
            [],
        )


class KnownSourceUrlTests(unittest.TestCase):
    def test_includes_published_and_failed_service_urls(self):
        live = music("2026-11-29", source_urls=["https://example.org/a.pdf"])
        report = {
            "missingFiles": [
                {"kind": "service", "url": "https://example.org/broken.pdf"},
                {"kind": "music", "url": "https://example.org/music.pdf"},
            ]
        }
        self.assertEqual(
            check_new_services.known_source_urls(live, report),
            {"https://example.org/a.pdf", "https://example.org/broken.pdf"},
        )


class MainTests(unittest.TestCase):
    def run_main(self, live, api_by_day, today):
        def fetch_json(session, url, required):
            return live if url.endswith("music.json") else {}

        outputs = []
        with (
            patch.object(check_new_services, "fetch_json", side_effect=fetch_json),
            patch.object(check_new_services, "antiochian_access_token", return_value="token"),
            patch.object(
                build_library,
                "liturgical_texts",
                side_effect=lambda session, token, day: [
                    {"type": "READ", **service} for service in api_by_day.get(day.isoformat(), [])
                ],
            ) as liturgical_texts,
            patch.object(build_library, "listed_service_blobs", return_value=[]),
            patch.object(
                check_new_services,
                "write_outputs",
                side_effect=lambda *args: outputs.append(args),
            ),
            patch("sys.argv", ["check", "--site-url", "https://site/", "--today", today]),
            patch("builtins.print"),
        ):
            check_new_services.main()
        return outputs[0], liturgical_texts

    def test_skips_the_api_when_weekends_are_populated(self):
        live = music("2026-12-05", "2026-12-06", range_=("2026-11-28", "2026-12-06"))
        output, liturgical_texts = self.run_main(live, {}, "2026-12-01")
        self.assertEqual(output, (False, date(2026, 11, 28), date(2026, 12, 6)))
        liturgical_texts.assert_not_called()

    def test_rebuilds_the_deployed_range_when_new_services_appear(self):
        live = music(
            "2026-11-29",
            range_=("2026-11-28", "2026-12-06"),
            source_urls=["https://example.org/nov29.pdf"],
        )
        api = {
            "2026-11-29": [{"url": "https://example.org/nov29.pdf", "label": "Liturgy"}],
            "2026-12-04": [{"url": "https://example.org/dec04.pdf", "label": "Vespers"}],
        }
        output, liturgical_texts = self.run_main(live, api, "2026-11-30")
        self.assertEqual(output, (True, date(2026, 11, 28), date(2026, 12, 6)))
        self.assertEqual(liturgical_texts.call_count, 9)

    def test_does_not_rebuild_when_the_api_has_nothing_new(self):
        live = music(
            "2026-11-29",
            range_=("2026-11-28", "2026-12-06"),
            source_urls=["https://example.org/nov29.pdf"],
        )
        api = {"2026-11-29": [{"url": "https://example.org/nov29.pdf", "label": "Liturgy"}]}
        output, _ = self.run_main(live, api, "2026-11-30")
        self.assertFalse(output[0])

    def test_checks_a_partially_populated_new_weekend(self):
        live = music(
            "2027-01-02", "2027-01-03",
            range_=("2027-01-02", "2027-01-03"),
        )
        api = {
            "2027-01-03": [{
                "url": "https://example.org/2027-01-03-Great-Vespers.pdf",
                "label": "Great Vespers",
                "type": "GREAT_VESPERS",
            }],
        }
        output, _ = self.run_main(live, api, "2027-01-02")
        self.assertEqual(output, (True, date(2027, 1, 2), date(2027, 1, 3)))


class WriteOutputsTests(unittest.TestCase):
    def test_appends_github_outputs(self):
        from tempfile import NamedTemporaryFile

        with NamedTemporaryFile("r", suffix=".txt") as output:
            with patch.dict("os.environ", {"GITHUB_OUTPUT": output.name}):
                check_new_services.write_outputs(True, date(2026, 11, 28), date(2026, 12, 6))
            self.assertEqual(
                output.read(), "rebuild=true\nstart=2026-11-28\nend=2026-12-06\n"
            )


if __name__ == "__main__":
    unittest.main()

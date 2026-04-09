#!/usr/bin/env python3

from __future__ import annotations

import argparse
import html
import http.cookiejar
import json
import re
import sys
import unicodedata
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass
from datetime import datetime
from zoneinfo import ZoneInfo


WARSAW_TZ = ZoneInfo("Europe/Warsaw")
DEFAULT_TIME = "08:00"
DEFAULT_CARRIER_KEYS = "PZ,P2,P3,P1,P5,P7,P9,P0,O1,P4"
DEFAULT_TRAIN_GROUP_KEYS = "G.EXPRESS_TRAINS,G.FAST_TRAINS,G.REGIONAL_TRAINS"
USER_AGENT = (
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/146.0.0.0 Safari/537.36"
)


class BilkomError(RuntimeError):
    pass


@dataclass
class Station:
    name: str
    station_id: str
    ext_id: str | None


def build_opener() -> urllib.request.OpenerDirector:
    cookie_jar = http.cookiejar.CookieJar()
    return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cookie_jar))


def normalize(text: str) -> str:
    ascii_only = unicodedata.normalize("NFKD", text)
    ascii_only = "".join(char for char in ascii_only if not unicodedata.combining(char))
    lowered = ascii_only.casefold()
    return re.sub(r"[^a-z0-9]+", " ", lowered).strip()


def request_json(opener: urllib.request.OpenerDirector, url: str) -> dict:
    request = urllib.request.Request(
        url,
        headers={
            "accept": "application/json, text/plain, */*",
            "user-agent": USER_AGENT,
            "x-requested-with": "XMLHttpRequest",
            "referer": "https://bilkom.pl/",
        },
    )
    with opener.open(request, timeout=30) as response:
        return json.load(response)


def request_text(opener: urllib.request.OpenerDirector, url: str) -> str:
    request = urllib.request.Request(
        url,
        headers={
            "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "user-agent": USER_AGENT,
            "referer": "https://bilkom.pl/",
        },
    )
    with opener.open(request, timeout=30) as response:
        return response.read().decode("utf-8", errors="replace")


def post_form(
    opener: urllib.request.OpenerDirector,
    url: str,
    payload: dict[str, str],
    referer_url: str,
) -> tuple[str, int, str]:
    request = urllib.request.Request(
        url,
        data=urllib.parse.urlencode(payload).encode("utf-8"),
        headers={
            "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "content-type": "application/x-www-form-urlencoded",
            "referer": referer_url,
            "user-agent": USER_AGENT,
        },
        method="POST",
    )
    with opener.open(request, timeout=30) as response:
        return (
            response.geturl(),
            response.status,
            response.read().decode("utf-8", errors="replace"),
        )


def post_json(
    opener: urllib.request.OpenerDirector,
    url: str,
    payload: dict,
    referer_url: str,
    request_id: str | None,
    session_id: str | None,
) -> dict:
    headers = {
        "accept": "application/json, text/plain, */*",
        "content-type": "application/json",
        "referer": referer_url,
        "user-agent": USER_AGENT,
        "x-requested-with": "XMLHttpRequest",
    }

    if request_id:
        headers["x-request-id"] = request_id
    else:
        headers["x-request-id"] = uuid.uuid4().hex

    if session_id:
        headers["x-session-id"] = session_id

    request = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers=headers,
        method="POST",
    )
    with opener.open(request, timeout=30) as response:
        return json.load(response)


def resolve_station(opener: urllib.request.OpenerDirector, query: str, source: str) -> Station:
    encoded_query = urllib.parse.quote(query)
    url = f"https://bilkom.pl/stacje/szukaj?q={encoded_query}&source={source}"
    payload = request_json(opener, url)
    stations = payload.get("stations", [])

    if not stations:
        raise BilkomError(f"No Bilkom stations found for '{query}'.")

    query_key = normalize(query)

    for station in stations:
        if normalize(station.get("name", "")) == query_key:
            return Station(
                name=station["name"],
                station_id=station["id"],
                ext_id=station.get("extId"),
            )

    for station in stations:
        if query_key in normalize(station.get("name", "")):
            return Station(
                name=station["name"],
                station_id=station["id"],
                ext_id=station.get("extId"),
            )

    first = stations[0]
    return Station(
        name=first["name"],
        station_id=first["id"],
        ext_id=first.get("extId"),
    )


def build_search_url(from_station: Station, to_station: Station, date_text: str, time_text: str) -> str:
    local_dt = datetime.strptime(f"{date_text} {time_text}", "%Y-%m-%d %H:%M").replace(tzinfo=WARSAW_TZ)
    query = {
        "basketKey": "",
        "carrierKeys": DEFAULT_CARRIER_KEYS,
        "trainGroupKeys": DEFAULT_TRAIN_GROUP_KEYS,
        "returnForOrderKey": "",
        "fromStation": from_station.name,
        "poczatkowa": from_station.station_id,
        "toStation": to_station.name,
        "docelowa": to_station.station_id,
        "middleStation1": "",
        "posrednia1": "",
        "posrednia1czas": "",
        "middleStation2": "",
        "posrednia2": "",
        "posrednia2czas": "",
        "data": local_dt.strftime("%d%m%Y%H%M"),
        "date": local_dt.strftime("%d/%m/%Y"),
        "time": local_dt.strftime("%H:%M"),
        "minChangeTime": "",
        "przyjazd": "false",
        "bilkomAvailOnly": "on",
    }
    return f"https://bilkom.pl/podroz?{urllib.parse.urlencode(query)}"


def extract_station_name(encoded_station: str) -> str:
    match = re.search(r"@O=([^@]+)@", encoded_station)
    return match.group(1) if match else encoded_station


def format_trip_timestamp(value: str) -> str:
    local_dt = datetime.strptime(value, "%Y%m%d%H%M").replace(tzinfo=WARSAW_TZ)
    return local_dt.isoformat()


def parse_trip_id(trip_id: str) -> list[dict]:
    segments = []

    for raw_segment in trip_id.split("§T$"):
        cleaned = raw_segment.removeprefix("¶HKI¶T$").removesuffix("¶KRCC¶#VE#1#")
        parts = cleaned.split("$")

        if len(parts) < 5:
            continue

        segments.append(
            {
                "from": extract_station_name(parts[0]),
                "to": extract_station_name(parts[1]),
                "departureTime": format_trip_timestamp(parts[2]),
                "arrivalTime": format_trip_timestamp(parts[3]),
                "train": parts[4].strip(),
            }
        )

    return segments


def parse_price_from_html(card_html: str) -> str | None:
    price_pattern = re.compile(r'<span class="price"[^>]*>([^<]*)</span>\s*<span class="currency">zł</span>')
    price_match = price_pattern.search(card_html)

    if not price_match:
        return None

    raw = price_match.group(1).replace("\xa0", "").replace(" ", "").replace(",", ".").strip()
    return raw or None


def parse_price_from_api(payload: dict) -> str | None:
    journey_prices = payload.get("journeyPrices") or []
    if not journey_prices:
        return None

    first_journey = journey_prices[0]
    first_offered_train = (first_journey.get("offeredTrains") or [None])[0] or {}
    total_price = first_journey.get("totalPrice")

    if total_price == 0 and first_offered_train.get("trainNumber") is None:
        return None
    if total_price is None:
        return None

    return f"{total_price / 100:.2f}"


def extract_form_fields(form_html: str) -> dict[str, str]:
    fields = {}

    for input_html in re.findall(r"<input\b[^>]*>", form_html):
        name_match = re.search(r'name="([^"]+)"', input_html)
        value_match = re.search(r'value="([^"]*)"', input_html)

        if not name_match or value_match is None:
            continue

        fields[name_match.group(1)] = html.unescape(value_match.group(1))

    return fields


def extract_pricing_payload(details_html: str, trip_id: str, index: int) -> dict:
    items = re.findall(r'data-partoftrip="([^"]+)"[^>]*data-partoftripobj="([^"]+)"', details_html)
    offered_trains = []
    seen_ids = set()

    for part_id_raw, part_obj_raw in items:
        part_id = html.unescape(part_id_raw)
        if part_id in seen_ids:
            continue

        seen_ids.add(part_id)
        offered_trains.append(
            {
                "partOfTripId": part_id,
                "partOfTrip": json.loads(html.unescape(part_obj_raw)),
            }
        )

    return {
        "journeyPrices": [
            {
                "offeredTrains": offered_trains,
                "id": index,
                "tripId": trip_id,
            }
        ]
    }


def extract_meta_content(html_text: str, meta_name: str) -> str | None:
    match = re.search(rf'<meta name="{meta_name}" content="([^"]*)"', html_text)
    return match.group(1) if match else None


def summarize_cart_page(html_text: str, final_url: str, status: int) -> dict:
    title_match = re.search(r"<title>(.*?)</title>", html_text, re.S)

    return {
        "url": final_url,
        "status": status,
        "title": " ".join(title_match.group(1).split()) if title_match else None,
        "containsCartKeyword": "koszyk" in html_text.lower(),
        "containsPassengerKeyword": "pasażer" in html_text.lower(),
        "containsLoginKeyword": "zaloguj" in html_text.lower(),
        "containsPaymentKeyword": "płatno" in html_text.lower(),
        "snippet": " ".join(re.sub(r"<[^>]+>", " ", html_text).split())[:500],
    }


def parse_results(
    opener: urllib.request.OpenerDirector,
    html_text: str,
    search_url: str,
    request_id: str | None,
    session_id: str | None,
    limit: int,
) -> list[dict]:
    card_pattern = re.compile(
        r'<div class="buy-tickets-wrapper(?P<class_extra>[^"]*)"[^>]*>'
        r'(?P<body>.*?)'
        r'(?P<form_html><form method="POST" action="/koszyk">.*?</form>)'
        r'(?P<warning><h6 class="dayWarning"[^>]*>.*?</h6>)?',
        re.S,
    )

    min_time_pattern = re.compile(r'data-min-time="([^"]+)"')
    warning_text_pattern = re.compile(r">([^<][^<]*)<", re.S)
    details_pattern = re.compile(r'<div class="details" id="details-\d+">(.*?)</div>\s*</div>\s*</div>', re.S)

    cards = list(card_pattern.finditer(html_text))
    details_blocks = [match.group(1) for match in details_pattern.finditer(html_text)]
    results = []

    for index, match in enumerate(cards):
        body = match.group("body")
        purchase_fields = extract_form_fields(match.group("form_html"))
        trip_id = purchase_fields.get("tripId", "")
        segments = parse_trip_id(trip_id)

        if not segments:
            continue

        min_time_match = min_time_pattern.search(match.group(0))
        warning_html = match.group("warning") or ""

        warning_texts = [
            " ".join(fragment.split())
            for fragment in warning_text_pattern.findall(warning_html)
            if fragment.strip()
        ]

        normalized_price = parse_price_from_html(body)
        if normalized_price is None and index < len(details_blocks):
            pricing_payload = extract_pricing_payload(details_blocks[index], trip_id, index)
            pricing_response = post_json(
                opener,
                "https://bilkom.pl/podroz/ceny",
                pricing_payload,
                search_url,
                request_id,
                session_id,
            )
            normalized_price = parse_price_from_api(pricing_response)

        class_extra = match.group("class_extra")
        station_changed = purchase_fields.get("stationChanged", "")
        notes = []

        if "best-price" in class_extra or "cheapest" in class_extra:
            notes.append("Marked by Bilkom as best price.")
        if station_changed:
            notes.append(re.sub(r"<[^>]+>", "", station_changed))
        if warning_texts:
            notes.extend(warning_texts)
        if normalized_price is None:
            notes.append("Price could not be resolved reliably from Bilkom yet.")

        result = {
            "id": trip_id,
            "departureStation": segments[0]["from"],
            "arrivalStation": segments[-1]["to"],
            "departureTime": segments[0]["departureTime"],
            "arrivalTime": segments[-1]["arrivalTime"],
            "price": {
                "amount": normalized_price,
                "currency": "PLN",
                "source": "html",
            },
            "purchase": {
                "action": "https://bilkom.pl/koszyk",
                "method": "POST",
                "fields": purchase_fields,
            },
            "segments": segments,
            "notes": notes,
        }

        if min_time_match:
            result["sellUntilEpochMs"] = int(min_time_match.group(1))

        results.append(result)

        if len(results) >= limit:
            break

    return results


def perform_search(
    from_query: str,
    to_query: str,
    date_text: str,
    time_text: str,
    limit: int,
) -> tuple[urllib.request.OpenerDirector, str, Station, Station, list[str], list[dict]]:
    opener = build_opener()
    from_station = resolve_station(opener, from_query, "FROMSTATION")
    to_station = resolve_station(opener, to_query, "TOSTATION")
    search_url = build_search_url(from_station, to_station, date_text, time_text)
    html_text = request_text(opener, search_url)
    request_id = extract_meta_content(html_text, "_request_id")
    session_id = extract_meta_content(html_text, "_session_id")
    connections = parse_results(opener, html_text, search_url, request_id, session_id, limit)

    if not connections:
        raise BilkomError("Bilkom search returned no parsable connections.")

    warnings = []
    if time_text == DEFAULT_TIME:
        warnings.append(f"No time provided, defaulted to {DEFAULT_TIME}.")
    if normalize(to_station.name) != normalize(to_query):
        warnings.append(f"Destination resolved to '{to_station.name}'.")
    if normalize(from_station.name) != normalize(from_query):
        warnings.append(f"Origin resolved to '{from_station.name}'.")

    return opener, search_url, from_station, to_station, warnings, connections


def run_search(from_query: str, to_query: str, date_text: str, time_text: str, limit: int) -> dict:
    _, search_url, from_station, to_station, warnings, connections = perform_search(
        from_query,
        to_query,
        date_text,
        time_text,
        limit,
    )

    return {
        "mode": "live",
        "provider": "bilkom",
        "searchUrl": search_url,
        "resolvedStations": {
            "from": {
                "name": from_station.name,
                "id": from_station.station_id,
                "extId": from_station.ext_id,
            },
            "to": {
                "name": to_station.name,
                "id": to_station.station_id,
                "extId": to_station.ext_id,
            },
        },
        "warnings": warnings,
        "connections": connections,
    }


def run_prepare_purchase(
    from_query: str,
    to_query: str,
    date_text: str,
    time_text: str,
    limit: int,
    connection_index: int,
    connection_id: str | None,
) -> dict:
    opener, search_url, from_station, to_station, warnings, connections = perform_search(
        from_query,
        to_query,
        date_text,
        time_text,
        limit,
    )

    if connection_id:
        selected_index = next(
            (index for index, connection in enumerate(connections) if connection.get("id") == connection_id),
            None,
        )

        if selected_index is None:
            raise BilkomError(
                "Requested connectionId was not found in the refreshed Bilkom results. "
                "Reuse the exact same from/to/date/time values as in search_connections."
            )
    else:
        if connection_index < 0 or connection_index >= len(connections):
            raise BilkomError(
                f"Connection index {connection_index} is out of range for {len(connections)} parsed connection(s)."
            )
        selected_index = connection_index

    selected = connections[selected_index]
    purchase = selected.get("purchase")

    if not purchase:
        raise BilkomError("Selected connection does not expose purchase form data.")

    post_url, post_status, post_body = post_form(
        opener,
        purchase["action"],
        purchase["fields"],
        search_url,
    )

    cart_preview = summarize_cart_page(post_body, post_url, post_status)

    if not cart_preview["snippet"]:
        try:
            cart_html = request_text(opener, "https://bilkom.pl/koszyk")
            cart_preview = summarize_cart_page(cart_html, "https://bilkom.pl/koszyk", 200)
        except Exception as error:
            warnings.append(f"Could not fetch cart preview after POST /koszyk: {error}")

    return {
        "mode": "purchase_ready",
        "provider": "bilkom",
        "searchUrl": search_url,
        "resolvedStations": {
            "from": {
                "name": from_station.name,
                "id": from_station.station_id,
                "extId": from_station.ext_id,
            },
            "to": {
                "name": to_station.name,
                "id": to_station.station_id,
                "extId": to_station.ext_id,
            },
        },
        "warnings": warnings,
        "selectedConnectionIndex": selected_index,
        "selectedConnection": selected,
        "purchase": purchase,
        "cartPreview": cart_preview,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Experimental Bilkom search-only client.")
    parser.add_argument("--from", dest="from_station", required=True)
    parser.add_argument("--to", dest="to_station", required=True)
    parser.add_argument("--date", required=True, help="Date in YYYY-MM-DD format.")
    parser.add_argument("--time", default=DEFAULT_TIME, help="Time in HH:MM format.")
    parser.add_argument("--limit", type=int, default=5)
    parser.add_argument("--prepare-purchase", action="store_true")
    parser.add_argument("--connection-index", type=int, default=0)
    parser.add_argument("--connection-id")
    args = parser.parse_args()

    try:
        if args.prepare_purchase:
            result = run_prepare_purchase(
                args.from_station,
                args.to_station,
                args.date,
                args.time,
                args.limit,
                args.connection_index,
                args.connection_id,
            )
        else:
            result = run_search(args.from_station, args.to_station, args.date, args.time, args.limit)
    except Exception as error:
        payload = {
            "mode": "error",
            "error": error.__class__.__name__,
            "message": str(error),
        }
        print(json.dumps(payload, ensure_ascii=False))
        return 1

    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

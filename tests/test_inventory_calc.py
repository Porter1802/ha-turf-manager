"""Stock worked out from counts, purchases and applications (pure, no hass)."""

from __future__ import annotations

from datetime import date
from typing import Any

import pytest

from custom_components.turf_manager.inventory import (
    RECORD_COUNT,
    RECORD_PURCHASE,
    compute_stock,
    season_spend,
    to_base,
)
from custom_components.turf_manager.models import Product

SEASON = date(2026, 7, 1)
THREEWAY = Product(
    id="tw", name="Threeway", product_type="fertiliser", rate=160.0, rate_unit="mL/100m²",
    pack_size=2.0, pack_unit="L", low_stock=0.5,
)


def _record(kind: str, start: str, amount: float, unit: str = "L", **extra: Any) -> dict[str, Any]:
    return {
        "id": f"{kind}-{start}", "type": kind, "product_id": extra.pop("product_id", "tw"),
        "product_name": "Threeway", "start": start, "date": start[:10],
        "all_day": extra.pop("all_day", False), "created": start, "amount": amount, "unit": unit,
        **extra,
    }


def _application(
    start: str, amount: float | None, *, all_day: bool = False, product_id: str = "tw", unit: str = "mL"
) -> dict[str, Any]:
    entry = {
        "id": f"app-{start}", "kind": "application", "lawn_id": "lawn", "start": start,
        "date": start[:10], "all_day": all_day, "product_id": product_id,
    }
    if amount is not None:
        entry["total_amount"], entry["total_unit"] = amount, unit
    return entry


def test_no_count_means_unknown() -> None:
    records = [_record(RECORD_PURCHASE, "2026-10-01T10:00:00+00:00", 2)]
    apps = [_application("2026-10-02T10:00:00+00:00", 400)]
    result = compute_stock(THREEWAY, records, apps, SEASON)
    assert result.stock is None
    assert result.count_needed is False
    assert result.low is None
    assert result.last_purchase["id"] == records[0]["id"]


def test_count_plus_purchases_minus_applications() -> None:
    records = [
        _record(RECORD_COUNT, "2026-10-01T10:00:00+00:00", 1),
        _record(RECORD_PURCHASE, "2026-10-02T10:00:00+00:00", 2, price=40.0),
    ]
    apps = [_application("2026-10-03T10:00:00+00:00", 400)]
    result = compute_stock(THREEWAY, records, apps, SEASON)
    assert result.stock == 2.6
    assert result.unit == "L"
    assert result.last_count["amount"] == 1
    assert result.spend_season == 40.0
    assert result.uncounted_applications == []


def test_purchase_and_application_before_count_ignored() -> None:
    records = [
        _record(RECORD_PURCHASE, "2026-09-01T10:00:00+00:00", 2),
        _record(RECORD_COUNT, "2026-10-01T10:00:00+00:00", 1.5),
    ]
    apps = [_application("2026-09-15T10:00:00+00:00", 400)]
    assert compute_stock(THREEWAY, records, apps, SEASON).stock == 1.5


def test_latest_count_wins() -> None:
    records = [
        _record(RECORD_COUNT, "2026-10-05T10:00:00+00:00", 3),
        _record(RECORD_COUNT, "2026-09-01T10:00:00+00:00", 1),
    ]
    assert compute_stock(THREEWAY, records, [], SEASON).stock == 3


def test_all_day_application_on_count_date_is_after() -> None:
    records = [_record(RECORD_COUNT, "2026-10-01T15:00:00+00:00", 1)]
    app = _application("2026-10-01T00:00:00+00:00", 200, all_day=True)
    result = compute_stock(THREEWAY, records, [app], SEASON)
    assert result.stock == 0.8
    assert result.same_day_applications == [app["id"]]


def test_mix_component_deducted() -> None:
    records = [_record(RECORD_COUNT, "2026-10-01T10:00:00+00:00", 1)]
    mix = {
        "id": "mix", "kind": "application", "lawn_id": "lawn", "start": "2026-10-02T10:00:00+00:00",
        "date": "2026-10-02", "all_day": False,
        "products": [
            {"product_id": "ba", "total_amount": 100.0, "total_unit": "mL"},
            {"product_id": "tw", "total_amount": 400.0, "total_unit": "mL"},
        ],
    }
    assert compute_stock(THREEWAY, records, [mix], SEASON).stock == 0.6


def test_other_products_ignored() -> None:
    records = [
        _record(RECORD_COUNT, "2026-10-01T10:00:00+00:00", 1),
        _record(RECORD_PURCHASE, "2026-10-02T10:00:00+00:00", 5, product_id="ba"),
    ]
    apps = [_application("2026-10-03T10:00:00+00:00", 400, product_id="ba")]
    assert compute_stock(THREEWAY, records, apps, SEASON).stock == 1


def test_uncounted_application_listed() -> None:
    records = [_record(RECORD_COUNT, "2026-10-01T10:00:00+00:00", 1)]
    app = _application("2026-10-02T10:00:00+00:00", None)
    result = compute_stock(THREEWAY, records, [app], SEASON)
    assert result.stock == 1
    assert result.uncounted_applications == [app["id"]]


def test_negative_stock_flags_count_needed() -> None:
    records = [_record(RECORD_COUNT, "2026-10-01T10:00:00+00:00", 0.2)]
    apps = [_application("2026-10-02T10:00:00+00:00", 400)]
    result = compute_stock(THREEWAY, records, apps, SEASON)
    assert result.stock == -0.2
    assert result.count_needed is True
    assert result.applications_left is None


@pytest.mark.parametrize(("amount", "low"), [(0.6, False), (0.5, True), (0.1, True)])
def test_low_stock_threshold(amount: float, low: bool) -> None:
    records = [_record(RECORD_COUNT, "2026-10-01T10:00:00+00:00", amount)]
    assert compute_stock(THREEWAY, records, [], SEASON).low is low


def test_low_is_none_without_level() -> None:
    product = Product(id="tw", name="Threeway", product_type="fertiliser", rate_unit="mL/100m²", pack_unit="L")
    records = [_record(RECORD_COUNT, "2026-10-01T10:00:00+00:00", 0.1)]
    assert compute_stock(product, records, [], SEASON).low is None


def test_applications_left() -> None:
    records = [_record(RECORD_COUNT, "2026-10-01T10:00:00+00:00", 2)]
    apps = [_application("2026-10-02T10:00:00+00:00", 400)]
    # 1.6 L left, 400 mL an application -> 4 more.
    assert compute_stock(THREEWAY, records, apps, SEASON).applications_left == 4


def test_cross_family_uses_density() -> None:
    granules = Product(
        id="tw", name="Granules", product_type="fertiliser", rate=2.5, rate_unit="kg/100m²",
        density=1.2, pack_unit="L",
    )
    records = [_record(RECORD_COUNT, "2026-10-01T10:00:00+00:00", 1)]
    apps = [_application("2026-10-02T10:00:00+00:00", 600, unit="g")]
    assert compute_stock(granules, records, apps, SEASON).stock == 0.5


def test_to_base() -> None:
    assert to_base(2, "kg", "g", None) == 2000
    assert to_base(2, "L", "mL", None) == 2000
    assert to_base(500, "mL", "g", 1.2) == 600
    assert to_base(600, "g", "mL", 1.2) == 500
    assert to_base(1, "L", "g", None) is None


def test_season_spend() -> None:
    records = [
        _record(RECORD_PURCHASE, "2026-06-30T10:00:00+00:00", 2, price=10.0),
        _record(RECORD_PURCHASE, "2026-07-01T10:00:00+00:00", 2, price=25.5),
        _record(RECORD_PURCHASE, "2026-08-01T10:00:00+00:00", 2),
        _record(RECORD_COUNT, "2026-08-02T10:00:00+00:00", 2, price=99.0),
    ]
    assert season_spend(records, SEASON) == 25.5

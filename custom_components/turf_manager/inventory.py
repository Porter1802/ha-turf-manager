"""Product stock, worked out from stock counts, purchases and logged applications.

Pure functions: the coordinator calls ``compute_stock`` for every tracked product at
each refresh, so stock is never stored, only derived from the log.

Rules:
- A stock count is the only starting point. With no count the stock is unknown (None).
- Stock = latest count + purchases after it - applications after it.
- "After" compares when things happened (``start``), not when they were logged.
  An all-day application on the count's own date counts as after the count.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import date
from math import floor
from typing import Any

from .const import MASS_PACK_UNITS
from .models import Product, entry_start
from .units import is_mass_unit

RECORD_PURCHASE = "purchase"
RECORD_COUNT = "count"

# Units of each family relative to its base (g or mL).
_FACTORS = {"g": 1.0, "kg": 1000.0, "mL": 1.0, "L": 1000.0}


def base_unit(product: Product) -> str:
    """The unit stock is summed in: grams or millilitres, following the rate unit."""
    if product.rate_unit:
        return "g" if is_mass_unit(product.rate_unit) else "mL"
    return "g" if product.pack_unit in MASS_PACK_UNITS else "mL"


def to_base(amount: float, unit: str, base: str, density: float | None) -> float | None:
    """``amount`` in ``unit`` (g, kg, mL or L) expressed in ``base`` (g or mL).

    Across mass and volume this needs the density (kg/L, which is g/mL); None without it.
    """
    value = amount * _FACTORS[unit]
    unit_is_mass = unit in MASS_PACK_UNITS
    if unit_is_mass == (base == "g"):
        return value
    if not density:
        return None
    return value * density if base == "g" else value / density


@dataclass(slots=True)
class ProductStock:
    """Stock of one tracked product."""

    product_id: str
    unit: str
    stock: float | None = None
    last_count: dict[str, Any] | None = None
    last_purchase: dict[str, Any] | None = None
    uncounted_applications: list[str] = field(default_factory=list)
    same_day_applications: list[str] = field(default_factory=list)
    count_needed: bool = False
    low: bool | None = None
    applications_left: int | None = None
    spend_season: float = 0.0

    def as_dict(self) -> dict[str, Any]:
        return asdict(self)


def _ordered(records: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(records, key=lambda r: (entry_start(r), r.get("created", "")))


def _components(entry: dict[str, Any], product_id: str) -> list[dict[str, Any]]:
    return [c for c in (entry.get("products") or [entry]) if c.get("product_id") == product_id]


def season_spend(records: list[dict[str, Any]], season_start: date) -> float:
    """Total price of purchases dated on or after ``season_start``."""
    return round(
        sum(
            r.get("price") or 0.0
            for r in records
            if r.get("type") == RECORD_PURCHASE and date.fromisoformat(r["date"]) >= season_start
        ),
        2,
    )


def compute_stock(
    product: Product,
    records: list[dict[str, Any]],
    applications: list[dict[str, Any]],
    season_start: date,
) -> ProductStock:
    """Work out a tracked product's stock from all inventory records and application entries."""
    pack_unit = product.pack_unit or base_unit(product)
    base = base_unit(product)
    mine = [r for r in records if r.get("product_id") == product.id]
    counts = _ordered([r for r in mine if r.get("type") == RECORD_COUNT])
    purchases = _ordered([r for r in mine if r.get("type") == RECORD_PURCHASE])
    result = ProductStock(
        product_id=product.id,
        unit=pack_unit,
        last_purchase=purchases[-1] if purchases else None,
        spend_season=season_spend(mine, season_start),
    )
    applied = [
        (entry, component)
        for entry in sorted(applications, key=entry_start)
        for component in _components(entry, product.id)
    ]
    latest_amount = next(
        (
            amount
            for entry, component in reversed(applied)
            if component.get("total_amount") is not None
            and (amount := to_base(component["total_amount"], component["total_unit"], base, product.density))
        ),
        None,
    )
    if not counts:
        return result

    latest = counts[-1]
    result.last_count = latest
    latest_start = entry_start(latest)
    total = to_base(latest["amount"], latest["unit"], base, product.density)
    if total is None:
        return result
    for purchase in purchases:
        if entry_start(purchase) > latest_start:
            total += to_base(purchase["amount"], purchase["unit"], base, product.density) or 0.0
    for entry, component in applied:
        same_day = bool(entry.get("all_day")) and entry.get("date") == latest["date"]
        if not (entry_start(entry) > latest_start or same_day):
            continue
        if same_day and entry["id"] not in result.same_day_applications:
            result.same_day_applications.append(entry["id"])
        amount = None
        if component.get("total_amount") is not None:
            amount = to_base(component["total_amount"], component["total_unit"], base, product.density)
        if amount is None:
            if entry["id"] not in result.uncounted_applications:
                result.uncounted_applications.append(entry["id"])
            continue
        total -= amount

    per_pack_unit = to_base(1.0, pack_unit, base, product.density) or 1.0
    result.stock = round(total / per_pack_unit, 3)
    result.count_needed = result.stock < 0
    if product.low_stock is not None:
        result.low = result.stock <= product.low_stock
    if total >= 0 and latest_amount:
        result.applications_left = floor(total / latest_amount)
    return result

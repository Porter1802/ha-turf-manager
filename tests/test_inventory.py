"""Product inventory: pack fields, purchases, stock counts and stock entities (fork feature F6)."""

from __future__ import annotations

from typing import Any

from homeassistant.const import CONF_NAME
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from pytest_homeassistant_custom_component.common import MockConfigEntry
from test_integration import _setup


async def _add_product(
    hass: HomeAssistant, entry: MockConfigEntry, details: dict[str, Any]
) -> dict[str, Any]:
    subflows = hass.config_entries.subentries
    result = await subflows.async_init((entry.entry_id, "product"), context={"source": "user"})
    result = await subflows.async_configure(result["flow_id"], {"preset": "custom"})
    result = await subflows.async_configure(result["flow_id"], dict(details))
    await hass.async_block_till_done()
    return result


def _product_sid(entry: MockConfigEntry, name: str) -> str:
    return next(
        sid
        for sid, sub in entry.subentries.items()
        if sub.subentry_type == "product" and sub.title == name
    )


THREEWAY = {
    CONF_NAME: "Threeway",
    "product_type": "fertiliser",
    "rate": 160.0,
    "rate_unit": "mL/100m²",
    "pgr_model": "none",
}


async def test_product_form_saves_pack_fields(hass: HomeAssistant) -> None:
    entry = await _setup(hass)
    result = await _add_product(
        hass, entry, {**THREEWAY, "pack_unit": "L", "pack_size": 2.0, "low_stock": 0.5}
    )
    assert result["type"] is FlowResultType.CREATE_ENTRY
    sid = _product_sid(entry, "Threeway")
    data = entry.subentries[sid].data
    assert data["pack_unit"] == "L"
    assert data["pack_size"] == 2.0
    assert data["low_stock"] == 0.5
    product = entry.runtime_data.coordinator.products()[sid]
    assert product.tracked is True
    assert (product.pack_size, product.pack_unit, product.low_stock) == (2.0, "L", 0.5)


async def test_pack_unit_none_is_not_saved(hass: HomeAssistant) -> None:
    entry = await _setup(hass)
    result = await _add_product(hass, entry, {**THREEWAY, "pack_unit": "none"})
    assert result["type"] is FlowResultType.CREATE_ENTRY
    sid = _product_sid(entry, "Threeway")
    data = entry.subentries[sid].data
    assert not {"pack_unit", "pack_size", "low_stock"} & set(data)
    assert entry.runtime_data.coordinator.products()[sid].tracked is False


async def test_pack_unit_defaults_to_none(hass: HomeAssistant) -> None:
    entry = await _setup(hass)
    result = await _add_product(hass, entry, THREEWAY)
    assert result["type"] is FlowResultType.CREATE_ENTRY
    sid = _product_sid(entry, "Threeway")
    assert "pack_unit" not in entry.subentries[sid].data


async def test_store_without_inventory_key_loads(hass: HomeAssistant, hass_storage: dict[str, Any]) -> None:
    from custom_components.turf_manager.store import TurfStore

    hass_storage["turf_manager.old"] = {
        "version": 1,
        "minor_version": 1,
        "key": "turf_manager.old",
        "data": {"temps": {}, "entries": [], "running": {}},
    }
    store = TurfStore(hass, "old")
    await store.async_load()
    assert store.inventory == []
    store.add_record({"id": "r1", "type": "count", "start": "2026-10-01T10:00:00+00:00"})
    assert store.get_record("r1")["type"] == "count"
    await store.async_save()
    assert set(hass_storage["turf_manager.old"]["data"]) == {"temps", "entries", "running", "inventory"}
    assert store.delete_record("r1")["id"] == "r1"
    assert store.delete_record("r1") is None
    assert store.inventory == []


async def test_cross_family_pack_unit_needs_density(hass: HomeAssistant) -> None:
    entry = await _setup(hass)
    granular = {
        CONF_NAME: "Granules",
        "product_type": "fertiliser",
        "rate": 2.5,
        "rate_unit": "kg/100m²",
        "pgr_model": "none",
        "pack_unit": "L",
    }
    result = await _add_product(hass, entry, granular)
    assert result["type"] is FlowResultType.FORM
    assert result["errors"] == {"pack_unit": "density_needed"}

    result = await hass.config_entries.subentries.async_configure(
        result["flow_id"], {**granular, "density": 1.1}
    )
    await hass.async_block_till_done()
    assert result["type"] is FlowResultType.CREATE_ENTRY
    assert entry.subentries[_product_sid(entry, "Granules")].data["pack_unit"] == "L"

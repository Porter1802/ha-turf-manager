"""Product inventory: pack fields, purchases, stock counts and stock entities (fork feature F6)."""

from __future__ import annotations

from typing import Any

import pytest
from homeassistant.const import CONF_NAME
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import device_registry as dr
from homeassistant.helpers import entity_registry as er
from pytest_homeassistant_custom_component.common import MockConfigEntry
from test_integration import _lawn_device_id, _setup

from custom_components.turf_manager.const import DOMAIN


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


TRACKED = {**THREEWAY, "pack_unit": "L", "pack_size": 2.0, "low_stock": 0.5}
COUNT_AT = "2026-10-01 10:00:00"
PURCHASE_AT = "2026-10-02 10:00:00"
APPLY_AT = "2026-10-03 10:00:00"


async def _tracked_setup(hass: HomeAssistant) -> MockConfigEntry:
    """Site with a 250 m² lawn and the tracked product Threeway (one application = 400 mL)."""
    entry = await _setup(hass, lawn={"area": 250.0})
    result = await _add_product(hass, entry, TRACKED)
    assert result["type"] is FlowResultType.CREATE_ENTRY
    return entry


async def _call(hass: HomeAssistant, service: str, data: dict[str, Any], response: bool = False) -> Any:
    return await hass.services.async_call(
        DOMAIN, service, data, blocking=True, return_response=response
    )


async def _inventory(hass: HomeAssistant, **data: Any) -> dict[str, Any]:
    return await _call(hass, "get_inventory", data, response=True)


def _stock(inventory: dict[str, Any], name: str = "Threeway") -> float | None:
    return next(p for p in inventory["products"] if p["name"] == name)["stock"]


async def _count_purchase_apply(hass: HomeAssistant) -> str:
    await _call(hass, "set_stock", {"product": "Threeway", "amount": 1, "datetime": COUNT_AT})
    await _call(hass, "log_purchase", {"product": "Threeway", "packs": 1, "price": 39.95,
                                       "supplier": "Lawnhub", "datetime": PURCHASE_AT})
    result = await _call(
        hass, "log_application",
        {"device_id": _lawn_device_id(hass), "product": "Threeway", "datetime": APPLY_AT},
        response=True,
    )
    return result["entries"][0]["id"]


async def test_purchase_count_and_application_update_stock(hass: HomeAssistant) -> None:
    await _tracked_setup(hass)
    inventory = await _inventory(hass)
    assert _stock(inventory) is None
    await _count_purchase_apply(hass)
    inventory = await _inventory(hass)
    assert _stock(inventory) == 2.6
    product = next(p for p in inventory["products"] if p["name"] == "Threeway")
    assert product["unit"] == "L"
    assert product["low_stock"] == 0.5
    assert product["product_type"] == "fertiliser"
    assert [r["type"] for r in inventory["records"]] == ["count", "purchase"]
    purchase = inventory["records"][1]
    assert (purchase["amount"], purchase["unit"], purchase["packs"]) == (2.0, "L", 1)
    assert (purchase["price"], purchase["supplier"]) == (39.95, "Lawnhub")
    assert purchase["product_name"] == "Threeway"
    assert "currency" in inventory and "spend_season" in inventory
    # Untracked products are not listed.
    assert [p["name"] for p in inventory["products"]] == ["Threeway"]


async def test_editing_application_date_across_count(hass: HomeAssistant) -> None:
    await _tracked_setup(hass)
    app_id = await _count_purchase_apply(hass)
    await _call(hass, "update_entry", {"entry_id": app_id, "date": "2026-09-30"})
    assert _stock(await _inventory(hass)) == 3.0
    await _call(hass, "update_entry", {"entry_id": app_id, "datetime": APPLY_AT})
    assert _stock(await _inventory(hass)) == 2.6
    await _call(hass, "delete_entry", {"entry_id": app_id})
    assert _stock(await _inventory(hass)) == 3.0


async def test_untracked_product_refused(hass: HomeAssistant) -> None:
    await _tracked_setup(hass)
    with pytest.raises(ServiceValidationError) as err:
        await _call(hass, "log_purchase", {"product": "Lawn food", "amount": 5})
    assert err.value.translation_key == "product_not_tracked"
    with pytest.raises(ServiceValidationError) as err:
        await _call(hass, "set_stock", {"product": "Lawn food", "amount": 5})
    assert err.value.translation_key == "product_not_tracked"


async def test_amount_or_packs(hass: HomeAssistant) -> None:
    entry = await _tracked_setup(hass)
    for data in ({"amount": 1, "packs": 1}, {}):
        with pytest.raises(ServiceValidationError) as err:
            await _call(hass, "log_purchase", {"product": "Threeway", **data})
        assert err.value.translation_key == "amount_or_packs"
    await _add_product(
        hass, entry, {**THREEWAY, CONF_NAME: "Loose", "pack_unit": "kg", "rate_unit": "kg/100m²"}
    )
    with pytest.raises(ServiceValidationError) as err:
        await _call(hass, "log_purchase", {"product": "Loose", "packs": 2})
    assert err.value.translation_key == "pack_size_needed"
    await _call(hass, "log_purchase", {"product": "Loose", "amount": 2})


async def test_future_dates_refused(hass: HomeAssistant) -> None:
    """A count or purchase dated in the future would freeze the stock until then."""
    await _tracked_setup(hass)
    for service, data in (
        ("set_stock", {"amount": 1}),
        ("log_purchase", {"amount": 1}),
    ):
        for when in ({"date": "2099-01-01"}, {"datetime": "2099-01-01 10:00:00"}):
            with pytest.raises(ServiceValidationError) as err:
                await _call(hass, service, {"product": "Threeway", **data, **when})
            assert err.value.translation_key == "record_date_in_future"
    assert (await _inventory(hass))["records"] == []


async def test_delete_inventory_record(hass: HomeAssistant) -> None:
    await _tracked_setup(hass)
    await _count_purchase_apply(hass)
    purchase = (await _inventory(hass))["records"][1]
    await _call(hass, "delete_inventory_record", {"record_id": purchase["id"]})
    assert _stock(await _inventory(hass)) == 0.6
    with pytest.raises(ServiceValidationError) as err:
        await _call(hass, "delete_inventory_record", {"record_id": purchase["id"]})
    assert err.value.translation_key == "record_not_found"


async def test_get_inventory_filters(hass: HomeAssistant) -> None:
    await _tracked_setup(hass)
    await _count_purchase_apply(hass)
    only = await _inventory(hass, start_date="2026-10-02")
    assert [r["type"] for r in only["records"]] == ["purchase"]
    assert (await _inventory(hass, product="Threeway"))["records"]
    with pytest.raises(ServiceValidationError):
        await _inventory(hass, product="Nope")


async def test_entries_untouched(hass: HomeAssistant) -> None:
    entry = await _tracked_setup(hass)
    await _count_purchase_apply(hass)
    store = entry.runtime_data.store
    assert [e["kind"] for e in store.entries] == ["application"]
    assert len(store.inventory) == 2


def _product_entities(hass: HomeAssistant, sid: str) -> dict[str, str | None]:
    registry = er.async_get(hass)
    return {
        "stock": registry.async_get_entity_id("sensor", DOMAIN, f"{sid}_product_stock"),
        "low": registry.async_get_entity_id("binary_sensor", DOMAIN, f"{sid}_product_low_stock"),
    }


def _product_device(hass: HomeAssistant, sid: str) -> dr.DeviceEntry | None:
    return next(
        (d for d in dr.async_get(hass).devices if (DOMAIN, sid) in d.identifiers), None
    )


async def test_tracked_product_has_device_and_stock_entities(hass: HomeAssistant) -> None:
    entry = await _tracked_setup(hass)
    sid = _product_sid(entry, "Threeway")
    device = _product_device(hass, sid)
    assert device is not None
    assert device.name == "Threeway"
    assert (device.config_entry_id, device.config_subentry_id) == (entry.entry_id, sid)
    assert _product_entities(hass, sid) == {
        "stock": "sensor.threeway_stock",
        "low": "binary_sensor.threeway_low_stock",
    }
    assert hass.states.get("sensor.threeway_stock").state == "unknown"

    await _count_purchase_apply(hass)
    await hass.async_block_till_done()
    state = hass.states.get("sensor.threeway_stock")
    assert float(state.state) == 2.6
    assert state.attributes["unit_of_measurement"] == "L"
    assert state.attributes["low_stock_level"] == 0.5
    assert state.attributes["applications_left"] == 6
    assert state.attributes["count_needed"] is False
    assert state.attributes["last_count"]["amount"] == 1
    assert hass.states.get("binary_sensor.threeway_low_stock").state == "off"

    await _call(hass, "set_stock", {"product": "Threeway", "amount": 0.5})
    await hass.async_block_till_done()
    assert float(hass.states.get("sensor.threeway_stock").state) == 0.5
    assert hass.states.get("binary_sensor.threeway_low_stock").state == "on"


async def test_untracked_products_have_no_entities(hass: HomeAssistant) -> None:
    entry = await _setup(hass)
    registry = er.async_get(hass)
    assert not [
        e for e in er.async_entries_for_config_entry(registry, entry.entry_id)
        if e.unique_id.endswith(("_product_stock", "_product_low_stock"))
    ]
    for sid, sub in entry.subentries.items():
        if sub.subentry_type == "product":
            assert _product_device(hass, sid) is None


async def test_tracked_product_without_level_has_no_low_stock_sensor(hass: HomeAssistant) -> None:
    entry = await _setup(hass)
    await _add_product(hass, entry, {**THREEWAY, "pack_unit": "L"})
    sid = _product_sid(entry, "Threeway")
    assert _product_entities(hass, sid) == {"stock": "sensor.threeway_stock", "low": None}


async def test_untracking_removes_entities_and_device(hass: HomeAssistant) -> None:
    entry = await _tracked_setup(hass)
    await _count_purchase_apply(hass)
    sid = _product_sid(entry, "Threeway")
    sub = entry.subentries[sid]

    # Removing the level drops only the low-stock sensor.
    data = {k: v for k, v in sub.data.items() if k != "low_stock"}
    hass.config_entries.async_update_subentry(entry, sub, data=data)
    await hass.async_block_till_done()
    assert _product_entities(hass, sid) == {"stock": "sensor.threeway_stock", "low": None}

    # Removing the pack unit drops the device and its entities; records stay.
    sub = entry.subentries[sid]
    data = {k: v for k, v in sub.data.items() if k not in ("pack_unit", "pack_size")}
    hass.config_entries.async_update_subentry(entry, sub, data=data)
    await hass.async_block_till_done()
    assert _product_entities(hass, sid) == {"stock": None, "low": None}
    assert _product_device(hass, sid) is None
    assert len(entry.runtime_data.store.inventory) == 2


async def test_deleting_product_keeps_records(hass: HomeAssistant) -> None:
    entry = await _tracked_setup(hass)
    await _count_purchase_apply(hass)
    sid = _product_sid(entry, "Threeway")
    hass.config_entries.async_remove_subentry(entry, sid)
    await hass.async_block_till_done()
    assert _product_device(hass, sid) is None
    assert _product_entities(hass, sid) == {"stock": None, "low": None}
    inventory = await _inventory(hass)
    assert inventory["products"] == []
    assert [r["product_name"] for r in inventory["records"]] == ["Threeway", "Threeway"]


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

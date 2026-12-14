"""The per-lawn "Track PGR" option (fork feature F1)."""

from __future__ import annotations

from typing import Any

from homeassistant.const import CONF_NAME
from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import entity_registry as er
from pytest_homeassistant_custom_component.common import MockConfigEntry
from test_integration import _setup

from custom_components.turf_manager.const import (
    CONF_GDD_TARGET,
    CONF_GRASS_TYPE,
    CONF_TRACK_PGR,
    DOMAIN,
)


def _lawn_id(entry: MockConfigEntry) -> str:
    return next(sid for sid, sub in entry.subentries.items() if sub.subentry_type == "lawn")


def _schema_default(result: dict[str, Any], name: str) -> Any:
    for key in result["data_schema"].schema:
        if key == name:
            return key.default()
    raise AssertionError(f"{name} not in form")


async def test_existing_lawn_defaults_to_tracking_pgr(recorder_mock: Any, hass: HomeAssistant) -> None:
    """A lawn saved by upstream (no track_pgr key) keeps every PGR entity."""
    entry = await _setup(hass)
    sid = _lawn_id(entry)
    assert CONF_TRACK_PGR not in entry.subentries[sid].data
    assert entry.runtime_data.coordinator.get_lawn(sid).track_pgr is True
    assert er.async_get(hass).async_get_entity_id("sensor", DOMAIN, f"{sid}_gdd_since_pgr") is not None


async def test_lawn_form_offers_track_pgr_and_saves_it(recorder_mock: Any, hass: HomeAssistant) -> None:
    entry = await _setup(hass)
    sid = _lawn_id(entry)
    before = entry.runtime_data
    subflows = hass.config_entries.subentries
    result = await subflows.async_init(
        (entry.entry_id, "lawn"), context={"source": "reconfigure", "subentry_id": sid}
    )
    assert _schema_default(result, CONF_TRACK_PGR) is True
    result = await subflows.async_configure(
        result["flow_id"],
        {CONF_NAME: "Front lawn", CONF_GRASS_TYPE: "warm", CONF_GDD_TARGET: 200, CONF_TRACK_PGR: False},
    )
    assert result["type"] is FlowResultType.ABORT
    assert result["reason"] == "reconfigure_successful"
    await hass.async_block_till_done()
    assert entry.subentries[sid].data[CONF_TRACK_PGR] is False
    assert entry.runtime_data is not before  # the change reloaded the entry
    assert entry.runtime_data.coordinator.get_lawn(sid).track_pgr is False

    # The edit form shows the saved value next time.
    result = await subflows.async_init(
        (entry.entry_id, "lawn"), context={"source": "reconfigure", "subentry_id": sid}
    )
    assert _schema_default(result, CONF_TRACK_PGR) is False


async def test_new_lawn_from_integration_page_can_start_with_pgr_off(
    recorder_mock: Any, hass: HomeAssistant
) -> None:
    entry = await _setup(hass)
    subflows = hass.config_entries.subentries
    result = await subflows.async_init((entry.entry_id, "lawn"), context={"source": "user"})
    assert _schema_default(result, CONF_TRACK_PGR) is True
    result = await subflows.async_configure(
        result["flow_id"],
        {CONF_NAME: "Back lawn", CONF_GRASS_TYPE: "warm", CONF_GDD_TARGET: 200, CONF_TRACK_PGR: False},
    )
    assert result["type"] is FlowResultType.CREATE_ENTRY
    await hass.async_block_till_done()
    back = next(s for s in entry.subentries.values() if s.title == "Back lawn")
    assert back.data[CONF_TRACK_PGR] is False

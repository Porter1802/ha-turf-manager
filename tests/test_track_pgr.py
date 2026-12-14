"""The per-lawn "Track PGR" option (fork feature F1)."""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any
from unittest.mock import AsyncMock

from homeassistant.const import CONF_NAME
from homeassistant.core import HomeAssistant, ServiceCall, SupportsResponse
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.helpers import entity_registry as er
from homeassistant.util import dt as dt_util
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_capture_events,
)
from test_integration import LAWN, _lawn_device_id, _setup

from custom_components.turf_manager.const import (
    CONF_GDD_TARGET,
    CONF_GRASS_TYPE,
    CONF_TRACK_PGR,
    CONF_WEATHER_ENTITY,
    DEFAULT_LOOKBACK_DAYS,
    DOMAIN,
    PGR_ENTITY_KEYS,
)


def _lawn_id(entry: MockConfigEntry) -> str:
    return next(sid for sid, sub in entry.subentries.items() if sub.subentry_type == "lawn")


def _schema_default(result: dict[str, Any], name: str) -> Any:
    for key in result["data_schema"].schema:
        if key == name:
            return key.default()
    raise AssertionError(f"{name} not in form")


def _pgr_entity_ids(hass: HomeAssistant, sid: str) -> dict[str, str | None]:
    """Registry entity id (or None) for every PGR entity of a lawn."""
    registry = er.async_get(hass)
    return {
        f"{platform}:{key}": registry.async_get_entity_id(platform, DOMAIN, f"{sid}_{key}")
        for platform, keys in PGR_ENTITY_KEYS.items()
        for key in keys
    }


async def _set_track_pgr(hass: HomeAssistant, entry: MockConfigEntry, value: bool) -> None:
    sid = _lawn_id(entry)
    sub = entry.subentries[sid]
    hass.config_entries.async_update_subentry(entry, sub, data={**sub.data, CONF_TRACK_PGR: value})
    await hass.async_block_till_done()


def _register_forecast(hass: HomeAssistant) -> None:
    """A month of 25/15 °C forecast days: 10 GDD a day for a warm lawn."""
    hass.states.async_set("weather.home", "sunny", {"temperature_unit": "°C"})
    today = dt_util.now().date()

    async def get_forecasts(call: ServiceCall) -> dict[str, Any]:
        forecast = [
            {
                "datetime": dt_util.start_of_local_day(today + timedelta(days=i)).isoformat(),
                "temperature": 25.0,
                "templow": 15.0,
            }
            for i in range(30)
        ]
        return {"weather.home": {"forecast": forecast}}

    hass.services.async_register(
        "weather", "get_forecasts", get_forecasts, supports_response=SupportsResponse.ONLY
    )


async def _calendar_summaries(hass: HomeAssistant) -> list[str]:
    now = dt_util.now()
    events = await hass.services.async_call(
        "calendar",
        "get_events",
        {
            "entity_id": f"calendar.{LAWN}",
            "start_date_time": (now - timedelta(days=30)).isoformat(),
            "end_date_time": (now + timedelta(days=60)).isoformat(),
        },
        blocking=True,
        return_response=True,
    )
    return [e["summary"] for e in events[f"calendar.{LAWN}"]["events"]]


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


def _device_id(hass: HomeAssistant, sid: str) -> str:
    """The lawn's device, found through a sensor every lawn has."""
    registry = er.async_get(hass)
    return registry.async_get(registry.async_get_entity_id("sensor", DOMAIN, f"{sid}_log_entries")).device_id


def _days_ago(days: int) -> date:
    return dt_util.now().date() - timedelta(days=days)


async def test_pgr_off_lawn_has_no_pgr_entities(recorder_mock: Any, hass: HomeAssistant) -> None:
    entry = await _setup(hass, lawn={CONF_TRACK_PGR: False})
    sid = _lawn_id(entry)
    assert {k: v for k, v in _pgr_entity_ids(hass, sid).items() if v} == {}
    assert [s.entity_id for s in hass.states.async_all() if "pgr" in s.entity_id] == []
    assert hass.states.get(f"number.{LAWN}_base_temperature") is None

    registry = er.async_get(hass)
    for platform, key in (
        ("sensor", "log_entries"),
        ("sensor", "gdd_today"),
        ("sensor", "mean_temperature_today"),
        ("sensor", "mean_temperature_yesterday"),
        ("calendar", "lawn_calendar"),
    ):
        entity_id = registry.async_get_entity_id(platform, DOMAIN, f"{sid}_{key}")
        assert entity_id is not None, key
        assert hass.states.get(entity_id) is not None, key


async def test_switch_off_then_on_restores_pgr(recorder_mock: Any, hass: HomeAssistant) -> None:
    entry = await _setup(hass)
    sid = _lawn_id(entry)
    applied = _days_ago(10).isoformat()
    await hass.services.async_call(
        DOMAIN, "log_pgr_application", {"device_id": _lawn_device_id(hass), "date": applied}, blocking=True
    )
    await hass.async_block_till_done()

    await _set_track_pgr(hass, entry, False)
    assert {k: v for k, v in _pgr_entity_ids(hass, sid).items() if v} == {}
    assert hass.states.get(f"sensor.{LAWN}_gdd_since_pgr") is None
    assert hass.states.get(f"binary_sensor.{LAWN}_pgr_due") is None

    await _set_track_pgr(hass, entry, True)
    state = hass.states.get(f"sensor.{LAWN}_gdd_since_pgr")
    assert state is not None
    assert state.attributes["last_application"] == applied
    assert state.attributes["days_since_application"] == 10


async def test_switch_off_then_on_keeps_entity_customisations(
    recorder_mock: Any, hass: HomeAssistant
) -> None:
    """A renamed PGR entity comes back under the user's id and name, so automations keep working."""
    entry = await _setup(hass)
    sid = _lawn_id(entry)
    registry = er.async_get(hass)
    registry.async_update_entity(
        f"sensor.{LAWN}_gdd_since_pgr", new_entity_id="sensor.my_gdd", name="My GDD"
    )
    await hass.async_block_till_done()

    await _set_track_pgr(hass, entry, False)
    assert registry.async_get_entity_id("sensor", DOMAIN, f"{sid}_gdd_since_pgr") is None
    await _set_track_pgr(hass, entry, True)

    assert registry.async_get_entity_id("sensor", DOMAIN, f"{sid}_gdd_since_pgr") == "sensor.my_gdd"
    assert registry.async_get("sensor.my_gdd").name == "My GDD"
    assert hass.states.get("sensor.my_gdd") is not None


async def test_pgr_off_calendar_has_no_projection(recorder_mock: Any, hass: HomeAssistant) -> None:
    _register_forecast(hass)
    entry = await _setup(hass, {CONF_WEATHER_ENTITY: "weather.home"})
    await hass.services.async_call(
        DOMAIN,
        "log_pgr_application",
        {"device_id": _lawn_device_id(hass), "date": _days_ago(1).isoformat()},
        blocking=True,
    )
    await hass.async_block_till_done()
    assert any(s.startswith("PGR due") for s in await _calendar_summaries(hass))

    await _set_track_pgr(hass, entry, False)
    summaries = await _calendar_summaries(hass)
    assert not any(s.startswith("PGR due") for s in summaries), summaries
    assert any(s.startswith("PGR: Primo Maxx") for s in summaries), summaries


async def test_pgr_product_still_logs_when_off(recorder_mock: Any, hass: HomeAssistant) -> None:
    """A PGR is logged like any application on a lawn not tracking PGR, and nothing falls due."""
    # A target this low would be passed on the first day, if the lawn tracked PGR.
    entry = await _setup(hass, lawn={CONF_TRACK_PGR: False, CONF_GDD_TARGET: 5.0})
    sid = _lawn_id(entry)
    for offset in (3, 2, 1):
        await hass.services.async_call(
            DOMAIN, "set_daily_temperature", {"date": _days_ago(offset).isoformat(), "mean": 30.0},
            blocking=True,
        )
    due_events = async_capture_events(hass, "turf_manager_pgr_due")
    await hass.services.async_call(
        DOMAIN,
        "log_application",
        {"device_id": _device_id(hass, sid), "product": "Primo Maxx", "date": _days_ago(3).isoformat()},
        blocking=True,
    )
    await hass.async_block_till_done()

    history = await hass.services.async_call(
        DOMAIN, "get_history", {"kind": ["application"]}, blocking=True, return_response=True
    )
    assert len(history["entries"]) == 1
    assert history["entries"][0]["is_pgr"] is True
    assert due_events == []


async def test_pgr_off_lawn_does_not_extend_backfill(recorder_mock: Any, hass: HomeAssistant) -> None:
    """An old PGR on a lawn not tracking PGR doesn't pull a year of temperatures."""
    entry = await _setup(hass, lawn={CONF_TRACK_PGR: False})
    sid = _lawn_id(entry)
    coordinator = entry.runtime_data.coordinator
    fetch = AsyncMock(return_value={})
    coordinator.source.async_fetch_days = fetch
    await hass.services.async_call(
        DOMAIN,
        "log_application",
        {"device_id": _device_id(hass, sid), "product": "Primo Maxx", "date": _days_ago(300).isoformat()},
        blocking=True,
    )
    await coordinator.async_refresh()
    await hass.async_block_till_done()

    earliest_allowed = _days_ago(DEFAULT_LOOKBACK_DAYS)
    starts = [call.args[0] for call in fetch.call_args_list]
    assert all(start >= earliest_allowed for start in starts), starts

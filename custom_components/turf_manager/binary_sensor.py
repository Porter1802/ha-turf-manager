"""Binary sensors for Turf Manager."""

from __future__ import annotations

from typing import Any

from homeassistant.components.binary_sensor import BinarySensorDeviceClass, BinarySensorEntity
from homeassistant.core import HomeAssistant
from homeassistant.helpers.entity_platform import AddConfigEntryEntitiesCallback

from . import TurfConfigEntry
from .const import SUBENTRY_LAWN
from .coordinator import TurfCoordinator
from .entity import TurfLawnEntity, TurfProductEntity, without_untracked_pgr


async def async_setup_entry(
    hass: HomeAssistant,
    entry: TurfConfigEntry,
    async_add_entities: AddConfigEntryEntitiesCallback,
) -> None:
    coordinator = entry.runtime_data.coordinator
    for subentry_id, subentry in entry.subentries.items():
        if subentry.subentry_type == SUBENTRY_LAWN:
            async_add_entities(
                without_untracked_pgr("binary_sensor", [PgrDueBinarySensor(coordinator, subentry_id)]),
                config_subentry_id=subentry_id,
            )
    for product in coordinator.products().values():
        if product.tracked and product.low_stock is not None:
            async_add_entities(
                [LowStockBinarySensor(coordinator, product.id)], config_subentry_id=product.id
            )


class PgrDueBinarySensor(TurfLawnEntity, BinarySensorEntity):
    """On when cumulative GDD since the last PGR application reaches the target."""

    def __init__(self, coordinator: TurfCoordinator, lawn_id: str) -> None:
        super().__init__(coordinator, lawn_id, "pgr_due")

    @property
    def is_on(self) -> bool | None:
        state = self.lawn_state
        if state is None or state.gdd_total is None:
            return None
        return state.due

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        state = self.lawn_state
        if state is None or state.gdd_total is None:
            return None
        return {
            "gdd": state.gdd_total,
            "target": state.target,
            "overdue_gdd": round(max(0.0, state.gdd_total - state.target), 1),
            "projected_due": state.projected_due.isoformat() if state.projected_due else None,
        }


class LowStockBinarySensor(TurfProductEntity, BinarySensorEntity):
    """On when a tracked product's stock is at or below its low-stock level."""

    _attr_device_class = BinarySensorDeviceClass.PROBLEM

    def __init__(self, coordinator: TurfCoordinator, product_id: str) -> None:
        super().__init__(coordinator, product_id, "product_low_stock")

    @property
    def is_on(self) -> bool | None:
        stock = self.stock
        return None if stock is None else stock.low

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        stock, product = self.stock, self.product
        if stock is None or product is None:
            return None
        return {"stock": stock.stock, "low_stock_level": product.low_stock}

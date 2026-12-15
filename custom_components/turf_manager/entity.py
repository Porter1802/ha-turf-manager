"""Base entities for Turf Manager."""

from __future__ import annotations

from collections.abc import Iterable

from homeassistant.helpers.device_registry import DeviceEntryType, DeviceInfo
from homeassistant.helpers.update_coordinator import CoordinatorEntity

from .const import DOMAIN, GRASS_COOL, GRASS_WARM, PGR_ENTITY_KEYS
from .coordinator import TurfCoordinator
from .inventory import ProductStock
from .models import Lawn, LawnState, Product

_GRASS_MODEL = {GRASS_COOL: "Cool-season lawn", GRASS_WARM: "Warm-season lawn"}


def without_untracked_pgr[E: TurfLawnEntity](platform: str, entities: Iterable[E]) -> list[E]:
    """Drop the PGR entities of lawns that don't track PGR."""
    pgr_keys = PGR_ENTITY_KEYS.get(platform, ())
    return [e for e in entities if e.lawn.track_pgr or e.translation_key not in pgr_keys]


class TurfLawnEntity(CoordinatorEntity[TurfCoordinator]):
    """An entity belonging to one lawn (one device per lawn subentry)."""

    _attr_has_entity_name = True

    def __init__(self, coordinator: TurfCoordinator, lawn_id: str, key: str) -> None:
        super().__init__(coordinator)
        self._lawn_id = lawn_id
        self._attr_translation_key = key
        self._attr_unique_id = f"{lawn_id}_{key}"
        lawn = coordinator.get_lawn(lawn_id)
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, lawn_id)},
            name=lawn.name,
            manufacturer="Turf Manager",
            model=_GRASS_MODEL.get(lawn.grass_type, "Lawn"),
            entry_type=DeviceEntryType.SERVICE,
        )

    @property
    def lawn(self) -> Lawn:
        return self.coordinator.get_lawn(self._lawn_id)

    @property
    def lawn_state(self) -> LawnState | None:
        if self.coordinator.data is None:
            return None
        return self.coordinator.data.lawns.get(self._lawn_id)

    @property
    def staged(self) -> dict:
        return self.coordinator.staged.setdefault(self._lawn_id, {})

    @property
    def available(self) -> bool:
        return (
            super().available
            and self._lawn_id in self.coordinator.config_entry.subentries
            and self.lawn_state is not None
        )


class TurfProductEntity(CoordinatorEntity[TurfCoordinator]):
    """An entity of one tracked product (one device per tracked product subentry)."""

    _attr_has_entity_name = True

    def __init__(self, coordinator: TurfCoordinator, product_id: str, key: str) -> None:
        super().__init__(coordinator)
        self._product_id = product_id
        self._attr_translation_key = key
        self._attr_unique_id = f"{product_id}_{key}"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, product_id)},
            name=coordinator.products()[product_id].name,
            manufacturer="Turf Manager",
            model="Product",
            entry_type=DeviceEntryType.SERVICE,
        )

    @property
    def product(self) -> Product | None:
        """The product, or None once it has been deleted (until the entry reloads)."""
        return self.coordinator.products().get(self._product_id)

    @property
    def stock(self) -> ProductStock | None:
        if self.coordinator.data is None or self.product is None:
            return None
        return self.coordinator.data.inventory.get(self._product_id)

    @property
    def available(self) -> bool:
        return super().available and self.stock is not None


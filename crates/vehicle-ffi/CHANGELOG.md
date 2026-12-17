# vehicle-ffi changelog

The C ABI keeps `MV_ABI_VERSION` (the major version) for as long as changes are additive: new functions, structs and constants only. Existing functions, struct layouts and constant values never change within a major version. `MV_ABI_MINOR` / `mv_abi_minor()` say which additions a library has.

## 1.3.0

- `MV_SURFACE_FOREST_FLOOR` (10): soil under leaves and needles (grip 0.55, rolling resistance 0.06). The game gives it to forest land cover.

## 1.2.0

- Tyre temperature and wear: `mv_vehicle_tyre_state(h, tyres, capacity)` with `MvTyreState` (tread and core °C, wear 0..1, grip factor), and `mv_vehicle_fit_tyres(h)` for a pit stop. `MvWheelTelemetry.temperature` now carries the tread temperature (0 when the car spec has no thermal model). `mv_vehicle_reset` keeps tyre temperatures and wear.
- The car spec's `tyre` block gains optional `load_sensitivity`, `nominal_load`, `thermal` and `wear`; all off if missing.

## 1.1.0

- `mv_abi_minor()` and `MV_ABI_MINOR`.
- Driver assists: `mv_vehicle_set_assists(h, abs, tcs, esc)` with levels 0 off, 1 low, 2 high, and `mv_vehicle_assist_state(h, &MvAssistState)` for the levels and which assists acted on the last substep. The car spec's optional `assists` block sets the starting levels (all off if missing); levels survive `mv_vehicle_reset`.

## 1.0.0 (tag `vehicle-ffi-v1.0.0`)

- First release for the Unreal plugin: forces-only stepping, two-phase wheel contacts, telemetry, wheel descriptions, reset, weather, mass properties, `MV_SURFACE_*`, and the `mv_ue_*` coordinate conversions.

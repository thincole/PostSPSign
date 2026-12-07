#!/system/bin/sh
# Magisk service.d daemon: MAX77705 PMIC Boxphone Charger + Watchdog Kick
# Works on SM-G981N, SM-G781N, SM-G990E inside unplugged USB data boxphone (floating D+/D-).
# - Supports online=1 (G981N/G781N), online=99 (G990E A14), online=4 (USB)
# - Kicks MAX77705 80s WDT via 0xbd=0xed (WDTCLR bit 0) every 5s
# - 72..80% hysteresis via Buck-only 5V bypass (0xb7=0x14) to prevent battery swelling
# - Thermal protection: >=45C drops to 1200mA, >=50C switches to Buck-only 5V bypass

LOCK_FILE=/data/local/tmp/samsung_boxchg.pid

if [ "$1" != "--daemon" ]; then
  if [ -f "$LOCK_FILE" ]; then
    OLD_PID=$(cat "$LOCK_FILE" 2>/dev/null)
    if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
      exit 0
    fi
  fi
  /data/adb/magisk/busybox setsid sh "$0" --daemon >/dev/null 2>&1 </dev/null &
  exit 0
fi

echo $$ > "$LOCK_FILE"
while [ "$(getprop sys.boot_completed)" != "1" ]; do
  sleep 2
done

CHG_DATA=/sys/class/power_supply/max77705-charger/data
BAT_DIR=/sys/class/power_supply/battery
[ -w "$CHG_DATA" ] || exit 0

echo 1 > "$BAT_DIR/batt_high_current_usb" 2>/dev/null || true
echo 80 > "$BAT_DIR/batt_full_capacity" 2>/dev/null || true

ALLOW_CHG=1
while true; do
  if [ -r "$CHG_DATA" ]; then
    B3_HEX=$(grep "^0xb3 " "$CHG_DATA" 2>/dev/null | awk '{print $3}')
    if [ -n "$B3_HEX" ]; then
      B3_DEC=$((B3_HEX))
      # Bits [6:5] == 0x60 (96) -> valid 5V present on CHGIN pin
      if [ $((B3_DEC & 96)) -eq 96 ]; then
        ONLINE=$(cat "$BAT_DIR/online" 2>/dev/null || echo 1)
        CAP=$(cat "$BAT_DIR/capacity" 2>/dev/null || echo 50)
        RAW_SOC=$(cat "$BAT_DIR/batt_read_raw_soc" 2>/dev/null || echo "")
        case "$RAW_SOC" in
          ''|*[!0-9]*) ;;
          *)
            if [ "$RAW_SOC" -ge 100 ] && [ "$RAW_SOC" -le 10500 ]; then
              RAW_CAP=$((RAW_SOC / 100))
              # When online=1 (floating D+/D- boxphone), sec_battery freezes 'capacity' downward-only;
              # always trust hardware fuelgauge raw SOC so 72..80% Buck-only cutoff actually triggers.
              if [ "$ONLINE" = "1" ] || [ "$RAW_CAP" -gt "$CAP" ]; then
                CAP=$RAW_CAP
              fi
            fi
            ;;
        esac
        TEMP=$(cat "$BAT_DIR/batt_temp" 2>/dev/null || echo 350)

        if [ "$CAP" -ge 80 ]; then
          ALLOW_CHG=0
        elif [ "$CAP" -le 72 ]; then
          ALLOW_CHG=1
        fi

        # Skip only native high-speed wall chargers (TA=3, HV=19, PD=22/27)
        case "$ONLINE" in
          3|19|22|27) ;;
          *)
            # Kick MAX77705 80s hardware watchdog timer (CHG_CNFG_06 bit 0 WDTCLR)
            echo "0xbd 0xed" > "$CHG_DATA" 2>/dev/null
            if [ "$TEMP" -ge 500 ]; then
              # Thermal guard >=50C: Buck-only 5V bypass (phone runs off 5V rail, battery rests)
              echo "0xc0 0xaf" > "$CHG_DATA" 2>/dev/null
              echo "0xb7 0x14" > "$CHG_DATA" 2>/dev/null
            elif [ "$ALLOW_CHG" -eq 0 ]; then
              # Battery >=80%: Buck-only 5V bypass (1400mA system rail, zero battery swelling)
              echo "0xc0 0xb7" > "$CHG_DATA" 2>/dev/null
              echo "0xb7 0x14" > "$CHG_DATA" 2>/dev/null
            elif [ "$TEMP" -ge 450 ]; then
              # Warm 45..49.9C: 1200mA input / 1000mA charge
              echo "0xb7 0x15" > "$CHG_DATA" 2>/dev/null
              echo "0xb9 0x54" > "$CHG_DATA" 2>/dev/null
              echo "0xc0 0xaf" > "$CHG_DATA" 2>/dev/null
            else
              # Normal <45C, <80%: 1400mA input (AICL bit7=1) / 1400mA charge
              echo "0xb7 0x15" > "$CHG_DATA" 2>/dev/null
              echo "0xb9 0x5c" > "$CHG_DATA" 2>/dev/null
              echo "0xc0 0xb7" > "$CHG_DATA" 2>/dev/null
            fi
            ;;
        esac
      fi
    fi
  fi
  sleep 5
done

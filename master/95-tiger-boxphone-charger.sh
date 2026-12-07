#!/system/bin/sh
# Magisk service.d daemon: BQ2560x (OSCAL TIGER 10) Boxphone Charger Ceiling Lift + 75..85% Bypass
# Fixes USB SDP 500mA / 4.6V VINDPM bottleneck inside floating D+/D- boxphones:
# - Lifts IINDPM 500mA -> 1200mA (REG00=0x0b), ICHG -> 1200mA (REG02=0x94), VINDPM 4.6V -> 4.4V (REG06=0xa5)
# - 75..85% hysteresis via NVDC Buck-only 5V bypass (REG01=0x0a) to power VSYS off 5V rail & prevent swelling
# - Thermal guard: >=45C drops to 800mA (REG00=0x07 / REG02=0x8e), >=50C switches to Buck-only bypass

LOCK_FILE=/data/local/tmp/tiger_boxchg.pid

if [ "$1" != "--daemon" ]; then
  if [ -f "$LOCK_FILE" ]; then
    OLD_PID=$(cat "$LOCK_FILE" 2>/dev/null)
    if [ -n "$OLD_PID" ] && kill -0 "$OLD_PID" 2>/dev/null; then
      exit 0
    fi
  fi
  if [ -x /data/adb/magisk/busybox ]; then
    /data/adb/magisk/busybox setsid sh "$0" --daemon >/dev/null 2>&1 </dev/null &
  else
    nohup sh "$0" --daemon >/dev/null 2>&1 </dev/null &
  fi
  exit 0
fi

echo $$ > "$LOCK_FILE"
while [ "$(getprop sys.boot_completed)" != "1" ]; do
  sleep 2
done

DBG_DIR=/sys/class/power_supply/bq2560x_charger/debug
BAT_DIR=/sys/class/power_supply/battery
PD_ONL=/sys/class/power_supply/sprd-tcpm-source-psy-sc27xx-pd/online
SEL="$DBG_DIR/bq2560x_sel_reg_id"
VAL="$DBG_DIR/bq2560x_reg_val"
[ -w "$SEL" ] && [ -w "$VAL" ] || exit 0

write_reg() {
  echo "$1" > "$SEL" 2>/dev/null
  echo "$2" > "$VAL" 2>/dev/null
}

ALLOW_CHG=1
while true; do
  VBUS_OK=$(cat "$PD_ONL" 2>/dev/null || echo 0)
  if [ "$VBUS_OK" = "1" ]; then
    CAP=$(cat "$BAT_DIR/capacity" 2>/dev/null || echo 50)
    TEMP=$(cat "$BAT_DIR/temp" 2>/dev/null || echo 350)

    if [ "$CAP" -ge 85 ]; then
      ALLOW_CHG=0
    elif [ "$CAP" -le 75 ]; then
      ALLOW_CHG=1
    fi

    if [ "$TEMP" -ge 500 ]; then
      # Thermal guard >=50C: NVDC Buck-only 5V bypass (VSYS runs off 5V, battery rests)
      write_reg 6 0xa5
      write_reg 0 0x0b
      write_reg 1 0x0a
    elif [ "$ALLOW_CHG" -eq 0 ]; then
      # Battery >=85%: NVDC Buck-only 5V bypass (1200mA system rail, zero swelling)
      write_reg 6 0xa5
      write_reg 0 0x0b
      write_reg 1 0x0a
    elif [ "$TEMP" -ge 450 ]; then
      # Warm 45..49.9C: 800mA input / 840mA charge
      write_reg 6 0xa5
      write_reg 0 0x07
      write_reg 2 0x8e
      write_reg 1 0x1a
    else
      # Normal <45C, <85%: 1200mA input / 1200mA charge / 4.4V VINDPM
      write_reg 6 0xa5
      write_reg 0 0x0b
      write_reg 2 0x94
      write_reg 1 0x1a
    fi
  fi
  sleep 5
done

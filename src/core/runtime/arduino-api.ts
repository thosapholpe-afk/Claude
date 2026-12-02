import { STOP, type Hal } from "./hal";
import { gaitParams, imuSample, type Mount, type Segment } from "../gait";

/** Character value: behaves like an integer in arithmetic, prints as a character. */
export class Char {
  constructor(public code: number) {}
  [Symbol.toPrimitive](hint: string) {
    return hint === "string" ? String.fromCharCode(this.code) : this.code;
  }
  toString() {
    return String.fromCharCode(this.code);
  }
  valueOf() {
    return this.code;
  }
}
const charCache = new Map<number, Char>();
export const __ch = (code: number) => {
  const c = ((Math.trunc(Number(code)) % 256) + 256) % 256;
  let ch = charCache.get(c);
  if (!ch) {
    ch = new Char(c);
    charCache.set(c, ch);
  }
  return ch;
};

const toNum = (x: unknown): number => {
  if (x instanceof Char) return x.code;
  if (typeof x === "boolean") return x ? 1 : 0;
  if (typeof x === "string") return Number(x) || 0;
  return Number(x) || 0;
};
const wrap = (x: unknown, bits: number, signed: boolean) => {
  let n = Math.trunc(toNum(x));
  if (!Number.isFinite(n)) return 0;
  const m = 2 ** bits;
  n = ((n % m) + m) % m;
  if (signed && n >= m / 2) n -= m;
  return n;
};

let patched = false;
function patchStringPrototype() {
  if (patched) return;
  patched = true;
  const def = (name: string, fn: (...a: unknown[]) => unknown) => {
    if (!(name in String.prototype)) Object.defineProperty(String.prototype, name, { value: fn, enumerable: false, writable: true, configurable: true });
  };
  def("toInt", function (this: string) {
    return Math.trunc(parseFloat(this)) || 0;
  });
  def("toFloat", function (this: string) {
    return parseFloat(this) || 0;
  });
  def("toDouble", function (this: string) {
    return parseFloat(this) || 0;
  });
  def("equals", function (this: string, o: unknown) {
    return this === String(o);
  });
  def("equalsIgnoreCase", function (this: string, o: unknown) {
    return this.toLowerCase() === String(o).toLowerCase();
  });
  def("c_str", function (this: string) {
    return this;
  });
  def("__charAt", function (this: string, i: unknown) {
    return __ch(this.charCodeAt(toNum(i)) || 0);
  });
  def("compareTo", function (this: string, o: unknown) {
    return this < String(o) ? -1 : this > String(o) ? 1 : 0;
  });
  def("startsWith_", function (this: string, o: unknown) {
    return this.startsWith(String(o));
  });
}

function formatC(fmt: string, args: unknown[]): string {
  let ai = 0;
  return String(fmt).replace(/%([-+ 0#]*)(\d+|\*)?(?:\.(\d+))?(hh|h|ll|l|z)?([diuxXfFeEgGcsp%])/g, (_m, flags: string, width: string, prec: string, _len, conv: string) => {
    if (conv === "%") return "%";
    const arg = args[ai++];
    let s: string;
    switch (conv) {
      case "d":
      case "i":
        s = String(Math.trunc(toNum(arg)));
        break;
      case "u":
        s = String(Math.trunc(toNum(arg)) >>> 0);
        break;
      case "x":
        s = (Math.trunc(toNum(arg)) >>> 0).toString(16);
        break;
      case "X":
        s = (Math.trunc(toNum(arg)) >>> 0).toString(16).toUpperCase();
        break;
      case "f":
      case "F":
        s = toNum(arg).toFixed(prec !== undefined ? Number(prec) : 6);
        break;
      case "e":
      case "E":
        s = toNum(arg).toExponential(prec !== undefined ? Number(prec) : 6);
        break;
      case "g":
      case "G":
        s = String(Number(toNum(arg).toPrecision(prec ? Number(prec) : 6)));
        break;
      case "c":
        s = arg instanceof Char ? arg.toString() : String.fromCharCode(toNum(arg));
        break;
      default:
        s = String(arg instanceof Char ? arg.toString() : arg);
    }
    const w = width && width !== "*" ? Number(width) : 0;
    if (s.length < w) {
      const left = flags.includes("-");
      const pad = flags.includes("0") && !left && conv !== "s" ? "0" : " ";
      s = left ? s.padEnd(w) : pad === "0" && s.startsWith("-") ? "-" + s.slice(1).padStart(w - 1, "0") : s.padStart(w, pad);
    }
    if (flags.includes("+") && toNum(arg) >= 0 && "dif".includes(conv)) s = "+" + s;
    return s;
  });
}

function printable(x: unknown, fmt?: unknown): string {
  if (x instanceof Char) return x.toString();
  if (typeof x === "number") {
    // print(float, n) means n decimals; print(int, BIN/OCT/HEX) means a base
    if (typeof fmt === "number" && !Number.isInteger(x) && Number.isFinite(x) && fmt >= 0 && fmt <= 10) return x.toFixed(fmt);
    if (fmt === 16) return (Math.trunc(x) >>> 0).toString(16).toUpperCase();
    if (fmt === 2) return (Math.trunc(x) >>> 0).toString(2);
    if (fmt === 8) return (Math.trunc(x) >>> 0).toString(8);
    if (typeof fmt === "number" && fmt !== 10) return x.toFixed(fmt);
    if (Number.isNaN(x)) return "nan";
    if (!Number.isFinite(x)) return x > 0 ? "inf" : "-inf";
    return Number.isInteger(x) ? String(x) : x.toFixed(2);
  }
  if (typeof x === "boolean") return x ? "1" : "0";
  if (x === null || x === undefined) return "";
  return String(x);
}

export function createArduinoGlobals(hal: Hal): Record<string, unknown> {
  patchStringPrototype();
  const board = hal.board;
  const warned = new Set<string>();
  const warnOnce = (k: string, msg: string) => {
    if (!warned.has(k)) {
      warned.add(k);
      hal.warn(msg);
    }
  };
  const P = (p: unknown) => {
    const pin = hal.pin(toNum(p));
    if (!pin) warnOnce(`pin${String(p)}`, `Pin ${String(p)} does not exist on ${board.short}`);
    return pin?.id;
  };
  let adcBits = board.family === "esp32" ? 12 : 10; // Arduino default resolution (Pico/ESP8266: 10-bit)
  let pwmBits = 8;
  const ledcChannels = new Map<number, { pin?: string; freq: number; bits: number }>();
  const ledcPins = new Map<string, { freq: number; bits: number }>();
  const startTime = Date.now();

  const SerialObj = {
    begin: (_baud?: unknown) => undefined,
    end: () => undefined,
    print: (x: unknown, f?: unknown) => hal.serialOut(printable(x, f)),
    println: (x: unknown = "", f?: unknown) => hal.serialOut(printable(x, f) + "\r\n"),
    printf: (fmt: unknown, ...a: unknown[]) => hal.serialOut(formatC(String(fmt), a)),
    write: (x: unknown) => hal.serialOut(typeof x === "string" ? x : String.fromCharCode(toNum(x))),
    available: () => hal.serialAvailable(),
    read: () => hal.serialRead(),
    peek: () => hal.serialPeek(),
    flush: () => undefined,
    setTimeout: () => undefined,
    readString: () => {
      let s = "";
      while (hal.serialAvailable()) s += String.fromCharCode(hal.serialRead());
      return s;
    },
    readStringUntil: (term: unknown) => {
      const code = toNum(term);
      let s = "";
      while (hal.serialAvailable()) {
        const c = hal.serialRead();
        if (c === code) break;
        s += String.fromCharCode(c);
      }
      return s;
    },
    parseInt: () => {
      let s = "";
      while (hal.serialAvailable()) {
        const c = hal.serialPeek();
        if ((c >= 48 && c <= 57) || (c === 45 && !s)) s += String.fromCharCode(hal.serialRead());
        else if (s) break;
        else hal.serialRead();
      }
      return parseInt(s, 10) || 0;
    },
    parseFloat: () => {
      let s = "";
      while (hal.serialAvailable()) {
        const c = hal.serialPeek();
        if ((c >= 48 && c <= 57) || c === 46 || (c === 45 && !s)) s += String.fromCharCode(hal.serialRead());
        else if (s) break;
        else hal.serialRead();
      }
      return parseFloat(s) || 0;
    },
  };
  const truthySerial = Object.assign(Object.create(null), SerialObj);

  // ----------------------------------------------------------------- Servo
  class Servo {
    pinId?: string;
    min = 544;
    max = 2400;
    us = 1500;
    attach(p: unknown, min?: unknown, max?: unknown) {
      this.pinId = P(p);
      if (min !== undefined) this.min = toNum(min);
      if (max !== undefined) this.max = toNum(max);
      if (this.pinId) {
        hal.setMode(this.pinId, "OUTPUT");
        hal.writeServo(this.pinId, this.us);
      }
      return 1;
    }
    setPeriodHertz() {}
    write(a: unknown) {
      let v = toNum(a);
      if (v < 200) {
        v = Math.max(0, Math.min(180, v));
        this.us = this.min + (v / 180) * (this.max - this.min);
      } else this.us = v;
      if (this.pinId) hal.writeServo(this.pinId, this.us);
    }
    writeMicroseconds(us: unknown) {
      this.us = toNum(us);
      if (this.pinId) hal.writeServo(this.pinId, this.us);
    }
    read() {
      return Math.round(((this.us - this.min) / (this.max - this.min)) * 180);
    }
    readMicroseconds() {
      return this.us;
    }
    attached() {
      return !!this.pinId;
    }
    detach() {
      if (this.pinId) hal.writeDigital(this.pinId, 0);
      this.pinId = undefined;
    }
  }

  // ----------------------------------------------------------------- AccelStepper
  /**
   * Step/direction driver control (AccelStepper library). Steps are integrated from
   * simulated time on every run()/runSpeed() call and handed to the driver wired to the
   * STEP pin, so the motor moves at the commanded rate without one event per pulse.
   */
  class AccelStepper {
    static FUNCTION = 0;
    static DRIVER = 1;
    static FULL2WIRE = 2;
    static FULL3WIRE = 3;
    static FULL4WIRE = 4;
    static HALF3WIRE = 6;
    static HALF4WIRE = 8;
    stepPin?: string;
    dirPin?: string;
    enPin?: string;
    pos = 0;
    target = 0;
    spd = 0;
    maxSpd = 1;
    acc = 0;
    frac = 0;
    last = -1;
    dirInv = false;
    enInv = false;
    driverId: string | null | undefined = undefined;
    dirLvl = -1;
    constructor(iface?: unknown, p1?: unknown, p2?: unknown) {
      if (toNum(iface ?? 1) === 1) {
        this.stepPin = P(p1 ?? 2);
        this.dirPin = P(p2 ?? 3);
      } else hal.warn("AccelStepper: only the DRIVER (step/dir) interface is simulated — use a stepper driver such as the A4988");
      if (this.stepPin) hal.setMode(this.stepPin, "OUTPUT");
      if (this.dirPin) hal.setMode(this.dirPin, "OUTPUT");
    }
    private publish() {
      if (!this.stepPin) return;
      if (this.driverId === undefined) this.driverId = hal.findPart(this.stepPin, ["a4988"])?.id ?? null;
      if (this.driverId) hal.setLib(this.driverId, { pos: this.pos, speed: this.spd });
      if (this.dirPin) {
        const lvl = (this.spd >= 0) !== this.dirInv ? 1 : 0;
        if (this.dirLvl !== lvl) {
          this.dirLvl = lvl;
          hal.writeDigital(this.dirPin, lvl);
        }
      }
    }
    private advance(toTarget: boolean) {
      const now = hal.nowMs() / 1000;
      if (this.last < 0) {
        this.last = now;
        this.publish();
        return false;
      }
      const dt = now - this.last;
      if (dt <= 0) return false;
      this.last = now;
      if (toTarget) {
        const togo = this.target - this.pos;
        const a = this.acc > 0 ? this.acc : 1e9;
        if (togo === 0 && Math.abs(this.spd) <= a * dt) {
          this.spd = 0;
          this.frac = 0;
          this.publish();
          return false;
        }
        const dir = Math.sign(togo) || -Math.sign(this.spd);
        const brake = (this.spd * this.spd) / (2 * a);
        if (Math.sign(this.spd) === dir && Math.abs(togo) <= brake) this.spd -= dir * a * dt;
        else this.spd += dir * a * dt;
        this.spd = Math.max(-this.maxSpd, Math.min(this.maxSpd, this.spd));
      }
      this.frac += this.spd * dt;
      let steps = Math.trunc(this.frac);
      if (toTarget) {
        const togo = this.target - this.pos;
        if (togo !== 0 && Math.sign(steps) === Math.sign(togo) && Math.abs(steps) > Math.abs(togo)) steps = togo;
      }
      if (steps) {
        this.frac -= steps;
        this.pos += steps;
      }
      this.publish();
      return steps !== 0;
    }
    setMaxSpeed(v: unknown) {
      this.maxSpd = Math.abs(toNum(v));
    }
    maxSpeed() {
      return this.maxSpd;
    }
    setAcceleration(a: unknown) {
      this.acc = Math.abs(toNum(a));
    }
    acceleration() {
      return this.acc;
    }
    setSpeed(v: unknown) {
      this.spd = Math.max(-this.maxSpd, Math.min(this.maxSpd, toNum(v)));
    }
    speed() {
      return this.spd;
    }
    runSpeed() {
      return this.advance(false);
    }
    run() {
      this.advance(true);
      return this.pos !== this.target || this.spd !== 0;
    }
    moveTo(p: unknown) {
      this.target = Math.round(toNum(p));
    }
    move(d: unknown) {
      this.target = this.pos + Math.round(toNum(d));
    }
    currentPosition() {
      return this.pos;
    }
    targetPosition() {
      return this.target;
    }
    distanceToGo() {
      return this.target - this.pos;
    }
    setCurrentPosition(p: unknown) {
      this.pos = this.target = Math.round(toNum(p));
      this.spd = 0;
      this.frac = 0;
      this.publish();
    }
    stop() {
      if (!this.spd) return;
      const a = this.acc || 1e9;
      this.target = this.pos + Math.sign(this.spd) * Math.ceil((this.spd * this.spd) / (2 * a));
    }
    isRunning() {
      return this.spd !== 0 || this.target !== this.pos;
    }
    async runToPosition() {
      while (this.run()) await hal.sleep(0.1);
    }
    async runToNewPosition(p: unknown) {
      this.moveTo(p);
      await this.runToPosition();
    }
    runSpeedToPosition() {
      if (this.pos === this.target) return false;
      if (Math.sign(this.spd) !== Math.sign(this.target - this.pos)) this.spd = Math.abs(this.spd) * Math.sign(this.target - this.pos);
      return this.advance(false);
    }
    setEnablePin(p: unknown) {
      this.enPin = P(p);
      if (this.enPin) {
        hal.setMode(this.enPin, "OUTPUT");
        this.enableOutputs();
      }
    }
    setPinsInverted(dirInv?: unknown, _stepInv?: unknown, enInv?: unknown) {
      this.dirInv = !!toNum(dirInv ?? 0);
      this.enInv = !!toNum(enInv ?? 0);
    }
    enableOutputs() {
      if (this.enPin) hal.writeDigital(this.enPin, this.enInv ? 0 : 1);
    }
    disableOutputs() {
      if (this.enPin) hal.writeDigital(this.enPin, this.enInv ? 1 : 0);
    }
    setMinPulseWidth() {}
  }

  // ----------------------------------------------------------------- DHT
  class DHT {
    pinId?: string;
    type: number;
    last = -1e9;
    cache = { t: NaN, h: NaN };
    constructor(p: unknown, type: unknown = 22) {
      this.pinId = P(p);
      this.type = toNum(type);
    }
    begin() {}
    private sample() {
      const now = hal.nowMs();
      if (now - this.last < 2000 && !Number.isNaN(this.cache.t)) return this.cache;
      this.last = now;
      const part = this.pinId ? hal.findPart(this.pinId, ["dht22"]) : undefined;
      if (!part) {
        warnOnce("dht", "DHT: no sensor found on that pin — check the DATA wire");
        this.cache = { t: NaN, h: NaN };
        return this.cache;
      }
      if (hal.partSupply(part.id, "VCC", "GND") < 2.9) {
        this.cache = { t: NaN, h: NaN };
        return this.cache;
      }
      const env = hal.env();
      const dht11 = this.type === 11 || part.props.model === "DHT11";
      const t = env.temperature + (Math.random() - 0.5) * 0.2;
      const h = Math.max(0, Math.min(100, env.humidity + (Math.random() - 0.5) * 1.2));
      this.cache = dht11 ? { t: Math.round(Math.max(0, Math.min(50, t))), h: Math.round(Math.max(20, Math.min(90, h))) } : { t: Math.round(t * 10) / 10, h: Math.round(h * 10) / 10 };
      return this.cache;
    }
    readTemperature(f: unknown = false) {
      const t = this.sample().t;
      return f ? (t * 9) / 5 + 32 : t;
    }
    readHumidity() {
      return this.sample().h;
    }
    computeHeatIndex(t: unknown, h: unknown, isF: unknown = true) {
      let T = toNum(t);
      if (!isF) T = (T * 9) / 5 + 32;
      const H = toNum(h);
      let hi = 0.5 * (T + 61 + (T - 68) * 1.2 + H * 0.094);
      if (hi > 79) hi = -42.379 + 2.04901523 * T + 10.14333127 * H - 0.22475541 * T * H - 0.00683783 * T * T - 0.05481717 * H * H + 0.00122874 * T * T * H + 0.00085282 * T * H * H - 0.00000199 * T * T * H * H;
      return isF ? hi : ((hi - 32) * 5) / 9;
    }
    convertCtoF(c: unknown) {
      return (toNum(c) * 9) / 5 + 32;
    }
    convertFtoC(f: unknown) {
      return ((toNum(f) - 32) * 5) / 9;
    }
  }

  // ----------------------------------------------------------------- I2C LCD
  let i2cPins: { sda?: string; scl?: string } = {};
  class LiquidCrystal_I2C {
    addr: number;
    cols: number;
    rows: number;
    cur = { c: 0, r: 0 };
    lines: string[];
    light = true;
    constructor(addr: unknown = 0x27, cols: unknown = 16, rows: unknown = 2) {
      this.addr = toNum(addr);
      this.cols = toNum(cols);
      this.rows = toNum(rows);
      this.lines = Array.from({ length: this.rows }, () => " ".repeat(this.cols));
    }
    private target() {
      const p = hal.findI2C(["lcd1602"], i2cPins.sda, i2cPins.scl);
      if (!p) {
        warnOnce("lcd", "LCD: no I²C display found — wire SDA/SCL to the board's I²C pins");
        return undefined;
      }
      const a = parseInt(String(p.props.address ?? "0x27"), 16);
      if (a !== this.addr) {
        warnOnce("lcdaddr", `LCD: nothing answers at 0x${this.addr.toString(16)} (display is at 0x${a.toString(16)})`);
        return undefined;
      }
      return p;
    }
    private flush() {
      const p = this.target();
      if (p) hal.setLib(p.id, { lcd: { lines: [...this.lines], backlight: this.light } });
    }
    init() {
      this.clear();
    }
    begin() {
      this.clear();
    }
    backlight() {
      this.light = true;
      this.flush();
    }
    noBacklight() {
      this.light = false;
      this.flush();
    }
    clear() {
      this.lines = this.lines.map(() => " ".repeat(this.cols));
      this.cur = { c: 0, r: 0 };
      this.flush();
    }
    home() {
      this.cur = { c: 0, r: 0 };
    }
    setCursor(c: unknown, r: unknown) {
      this.cur = { c: toNum(c), r: Math.min(this.rows - 1, toNum(r)) };
    }
    print(x: unknown, f?: unknown) {
      const s = printable(x, f);
      for (const ch of s) {
        if (this.cur.c < this.cols && this.cur.r < this.rows) {
          const line = this.lines[this.cur.r];
          this.lines[this.cur.r] = line.slice(0, this.cur.c) + ch + line.slice(this.cur.c + 1);
        }
        this.cur.c++;
      }
      this.flush();
      return s.length;
    }
    write(x: unknown) {
      return this.print(x instanceof Char ? x : __ch(toNum(x)));
    }
    display() {}
    noDisplay() {}
    cursor() {}
    noCursor() {}
    blink() {}
    noBlink() {}
    createChar() {}
    scrollDisplayLeft() {}
    scrollDisplayRight() {}
  }

  // ----------------------------------------------------------------- NeoPixel
  class Adafruit_NeoPixel {
    n: number;
    pinId?: string;
    px: number[];
    bright = 255;
    static Color(r: unknown, g: unknown, b: unknown) {
      return ((toNum(r) & 255) << 16) | ((toNum(g) & 255) << 8) | (toNum(b) & 255);
    }
    static ColorHSV(h: unknown, s: unknown = 255, v: unknown = 255) {
      const H = ((toNum(h) % 65536) / 65536) * 6;
      const S = toNum(s) / 255;
      const V = toNum(v) / 255;
      const i = Math.floor(H);
      const f = H - i;
      const p = V * (1 - S);
      const q = V * (1 - S * f);
      const t = V * (1 - S * (1 - f));
      const [r, g, b] = [
        [V, t, p],
        [q, V, p],
        [p, V, t],
        [p, q, V],
        [t, p, V],
        [V, p, q],
      ][i % 6];
      return Adafruit_NeoPixel.Color(r * 255, g * 255, b * 255);
    }
    static gamma32(c: unknown) {
      return toNum(c);
    }
    constructor(n: unknown = 12, p: unknown = 6, _t?: unknown) {
      this.n = toNum(n);
      this.pinId = P(p);
      this.px = new Array(this.n).fill(0);
    }
    Color(r: unknown, g: unknown, b: unknown) {
      return Adafruit_NeoPixel.Color(r, g, b);
    }
    ColorHSV(h: unknown, s?: unknown, v?: unknown) {
      return Adafruit_NeoPixel.ColorHSV(h, s, v);
    }
    gamma32(c: unknown) {
      return toNum(c);
    }
    begin() {
      if (this.pinId) hal.setMode(this.pinId, "OUTPUT");
    }
    setPixelColor(i: unknown, r: unknown, g?: unknown, b?: unknown) {
      const k = toNum(i);
      if (k < 0 || k >= this.n) return;
      this.px[k] = g === undefined ? toNum(r) : Adafruit_NeoPixel.Color(r, g, b);
    }
    getPixelColor(i: unknown) {
      return this.px[toNum(i)] ?? 0;
    }
    fill(c: unknown = 0, first: unknown = 0, count: unknown = 0) {
      const f = toNum(first);
      const cnt = toNum(count) || this.n - f;
      for (let i = f; i < f + cnt && i < this.n; i++) this.px[i] = toNum(c);
    }
    clear() {
      this.px.fill(0);
    }
    setBrightness(b: unknown) {
      this.bright = toNum(b);
    }
    getBrightness() {
      return this.bright;
    }
    numPixels() {
      return this.n;
    }
    show() {
      if (!this.pinId) return;
      const p = hal.findPart(this.pinId, ["neopixel-ring"]);
      if (!p) {
        warnOnce("neo", "NeoPixel: no ring found on the data pin");
        return;
      }
      const k = this.bright / 255;
      hal.setLib(p.id, {
        pixels: this.px.map((c) => {
          const r = Math.round(((c >> 16) & 255) * k);
          const g = Math.round(((c >> 8) & 255) * k);
          const b = Math.round((c & 255) * k);
          return (r << 16) | (g << 8) | b;
        }),
      });
    }
  }

  // ----------------------------------------------------------------- WiFi / MQTT
  const isWifiBoard = !!board.wifi;
  const WiFi = {
    mode: () => undefined,
    begin: (ssid?: unknown) => {
      if (!isWifiBoard) {
        warnOnce("wifi", `${board.short} has no Wi-Fi radio — use an ESP32, ESP8266 or Pico W`);
        return;
      }
      hal.wifiStart = hal.nowMs();
      hal.serialOut("");
      void ssid;
    },
    status: () => (isWifiBoard && hal.wifiStart !== null && hal.nowMs() - hal.wifiStart > 1200 ? 3 : 6),
    isConnected: () => isWifiBoard && hal.wifiStart !== null && hal.nowMs() - hal.wifiStart > 1200,
    localIP: () => "192.168.1.42",
    macAddress: () => "24:6F:28:AB:CD:EF",
    RSSI: () => -48 - Math.round(Math.random() * 6),
    disconnect: () => {
      hal.wifiStart = null;
    },
    setHostname: () => undefined,
    SSID: () => "Thosaphol-Sim",
  };
  class WiFiClient {}
  class WiFiClientSecure {
    setInsecure() {}
    setCACert() {}
  }
  class IPAddress {
    parts: number[];
    constructor(...p: unknown[]) {
      this.parts = p.map(toNum);
    }
    toString() {
      return this.parts.join(".");
    }
  }
  class PubSubClient {
    cb: ((topic: string, payload: Char[], len: number) => unknown) | null = null;
    isConn = false;
    host = "";
    off: (() => void) | null = null;
    subs = new Set<string>();
    constructor(_client?: unknown) {}
    setServer(host: unknown, _port?: unknown) {
      this.host = String(host);
      return this;
    }
    setCallback(cb: (topic: string, payload: Char[], len: number) => unknown) {
      this.cb = cb;
      return this;
    }
    setBufferSize() {
      return true;
    }
    setKeepAlive() {
      return this;
    }
    connect(_id?: unknown) {
      if (!WiFi.isConnected()) return false;
      this.isConn = true;
      this.off?.();
      this.off = hal.mqtt.onMessage((topic, payload) => {
        if (!this.cb) return;
        if (![...this.subs].some((s) => topicMatch(s, topic))) return;
        const bytes = [...payload].map((c) => __ch(c.charCodeAt(0)));
        void Promise.resolve(this.cb(topic, bytes, bytes.length)).catch(() => undefined);
      });
      return true;
    }
    connected() {
      return this.isConn && WiFi.isConnected();
    }
    disconnect() {
      this.isConn = false;
      this.off?.();
    }
    publish(topic: unknown, payload: unknown, retained: unknown = false) {
      if (!this.isConn) return false;
      hal.mqtt.publish(String(topic), payload instanceof Char ? payload.toString() : String(payload), Boolean(retained));
      return true;
    }
    subscribe(topic: unknown) {
      this.subs.add(String(topic));
      hal.mqtt.subscribe(String(topic));
      return true;
    }
    unsubscribe(topic: unknown) {
      this.subs.delete(String(topic));
      hal.mqtt.unsubscribe(String(topic));
      return true;
    }
    loop() {
      return this.isConn;
    }
    state() {
      return this.isConn ? 0 : -1;
    }
  }

  // ----------------------------------------------------------------- I²C sensors
  const I2C_DEFAULT: Record<string, string> = { lcd1602: "0x27", bme280: "0x76", bh1750: "0x23" };
  /** Every powered device on the bus with its 7-bit address. */
  const i2cDevices = () =>
    Object.keys(I2C_DEFAULT)
      .map((type) => {
        const p = hal.findI2C([type], i2cPins.sda, i2cPins.scl);
        return p ? { ...p, type, addr: parseInt(String(p.props.address ?? I2C_DEFAULT[type]), 16) } : undefined;
      })
      .filter(Boolean) as { id: string; props: Record<string, unknown>; type: string; addr: number }[];
  const i2cFind = (type: string, addr?: number) => i2cDevices().find((d) => d.type === type && (addr === undefined || d.addr === addr));
  /** Barometric altitude (m) from pressure (hPa) and sea-level pressure. */
  const altitude = (hPa: number, sea: number) => 44330 * (1 - Math.pow(hPa / sea, 0.1903));

  class Adafruit_BME280 {
    addr = 0x76;
    ok = false;
    constructor(..._a: unknown[]) {}
    begin(addr: unknown = 0x76, _wire?: unknown) {
      this.addr = toNum(addr);
      const d = i2cFind("bme280", this.addr);
      if (!d) {
        const any = i2cFind("bme280");
        warnOnce("bme", any ? `BME280: nothing at 0x${this.addr.toString(16)} — the sensor is set to 0x${any.addr.toString(16)}` : "BME280: no sensor found — wire SDA/SCL to the board's I²C pins and power it");
      }
      this.ok = !!d;
      return this.ok;
    }
    private dev() {
      return i2cFind("bme280", this.addr);
    }
    readTemperature() {
      return this.dev() ? Math.round((hal.env().temperature + (Math.random() - 0.5) * 0.04) * 100) / 100 : NaN;
    }
    readHumidity() {
      const d = this.dev();
      if (!d) return NaN;
      if (d.props.model === "BMP280") return 0;
      return Math.round(Math.max(0, Math.min(100, hal.env().humidity + (Math.random() - 0.5) * 0.2)) * 100) / 100;
    }
    /** Pa */
    readPressure() {
      return this.dev() ? Math.round((hal.env().pressure + (Math.random() - 0.5) * 0.04) * 100 * 100) / 100 : NaN;
    }
    readAltitude(sea: unknown = 1013.25) {
      return this.dev() ? altitude(hal.env().pressure, toNum(sea)) : NaN;
    }
    seaLevelForAltitude(alt: unknown, hPa: unknown) {
      return toNum(hPa) / Math.pow(1 - toNum(alt) / 44330, 5.255);
    }
    setSampling() {}
    takeForcedMeasurement() {
      return true;
    }
    sensorID() {
      return 0x60;
    }
  }

  class BH1750 {
    addr = 0x23;
    constructor(addr: unknown = 0x23) {
      this.addr = toNum(addr) || 0x23;
    }
    begin(..._a: unknown[]) {
      const ok = !!i2cFind("bh1750");
      if (!ok) warnOnce("bh1750", "BH1750: no light sensor found — wire SDA/SCL to the board's I²C pins and power it");
      return ok;
    }
    configure() {
      return true;
    }
    measurementReady() {
      return true;
    }
    readLightLevel() {
      if (!i2cFind("bh1750")) return -2;
      const lux = Math.max(0, Math.min(65535, hal.env().lux));
      return Math.round(lux * 1.2) / 1.2;
    }
  }

  class OneWire {
    pinId?: string;
    constructor(p: unknown) {
      this.pinId = P(p);
    }
    reset() {
      return this.probe() ? 1 : 0;
    }
    probe() {
      const part = this.pinId ? hal.findPart(this.pinId, ["ds18b20"]) : undefined;
      return part && part.pin === "DATA" && hal.partSupply(part.id, "VCC", "GND") > 2.9 ? part : undefined;
    }
  }

  class DallasTemperature {
    bus?: OneWire;
    res = 12;
    constructor(bus?: unknown) {
      this.bus = bus instanceof OneWire ? bus : undefined;
    }
    begin() {
      if (!this.bus?.probe()) warnOnce("ds18b20", "DS18B20: no probe found on that pin — check the yellow DATA wire and power");
    }
    getDeviceCount() {
      return this.bus?.probe() ? 1 : 0;
    }
    setResolution(bits: unknown) {
      this.res = Math.max(9, Math.min(12, toNum(bits)));
    }
    setWaitForConversion() {}
    requestTemperatures() {
      return true;
    }
    private read() {
      if (!this.bus?.probe()) return -127;
      const step = 0.5 / Math.pow(2, this.res - 9);
      return Math.round((hal.env().temperature + (Math.random() - 0.5) * 0.1) / step) * step;
    }
    getTempCByIndex(i: unknown = 0) {
      return toNum(i) === 0 ? this.read() : -127;
    }
    getTempFByIndex(i: unknown = 0) {
      const c = this.getTempCByIndex(i);
      return c === -127 ? -196.6 : (c * 9) / 5 + 32;
    }
    getTempC() {
      return this.read();
    }
    toFahrenheit(c: unknown) {
      return (toNum(c) * 9) / 5 + 32;
    }
  }

  // ----------------------------------------------------------------- I²C buses (Wire, Wire1)
  /** Register file of each MPU6050, by part id. */
  const mpuRegs = new Map<string, { regs: Uint8Array; ptr: number }>();
  const mpuState = (id: string) => {
    let d = mpuRegs.get(id);
    if (!d) {
      d = { regs: new Uint8Array(128), ptr: 0 };
      d.regs[0x6b] = 0x40; // PWR_MGMT_1: asleep after power-up
      d.regs[0x75] = 0x68; // WHO_AM_I
      mpuRegs.set(id, d);
    }
    return d;
  };
  const mpuWrite = (d: { regs: Uint8Array }, reg: number, v: number) => {
    if (reg === 0x75 || (reg >= 0x3b && reg <= 0x48)) return; // read-only
    if (reg === 0x6b && v & 0x80) {
      d.regs.fill(0);
      d.regs[0x6b] = 0x40;
      d.regs[0x75] = 0x68;
      return;
    }
    d.regs[reg] = v & 0xff;
  };
  /** Latch a fresh sample into ACCEL_XOUT_H … GYRO_ZOUT_L for this read. */
  const mpuSample = (dev: { id: string; props: Record<string, unknown>; addr: number }, d: { regs: Uint8Array }) => {
    const put = (reg: number, v: number) => {
      const x = Math.max(-32768, Math.min(32767, Math.round(v))) & 0xffff;
      d.regs[reg] = x >> 8;
      d.regs[reg + 1] = x & 0xff;
    };
    if (d.regs[0x6b] & 0x40) {
      for (let r = 0x3b; r <= 0x48; r++) d.regs[r] = 0;
      warnOnce(`mpusleep${dev.id}`, `MPU6050 at 0x${dev.addr.toString(16)} is asleep — write 0 to PWR_MGMT_1 (0x6B) first`);
      return;
    }
    const leg = hal.findType("gait-leg");
    const seg = String(dev.props.segment ?? "static") as Segment;
    const s = imuSample(hal.nowMs() / 1000, gaitParams(leg?.props), {
      segment: seg,
      mount: String(dev.props.mount ?? "lateral") as Mount,
      leg: dev.props.leg === "left" ? "left" : "right",
      tilt: Number(dev.props.tilt ?? 0),
      seed: dev.addr + dev.id.length * 0.37 + dev.id.charCodeAt(dev.id.length - 1) * 0.011,
    });
    const aLsb = 16384 / (1 << ((d.regs[0x1c] >> 3) & 3));
    const gLsb = 131 / (1 << ((d.regs[0x1b] >> 3) & 3));
    put(0x3b, s.ax * aLsb);
    put(0x3d, s.ay * aLsb);
    put(0x3f, s.az * aLsb);
    put(0x41, (s.temp - 36.53) * 340);
    put(0x43, s.gx * gLsb);
    put(0x45, s.gy * gLsb);
    put(0x47, s.gz * gLsb);
  };

  class TwoWire {
    bus: number;
    sda?: string;
    scl?: string;
    clock = 100_000;
    private txAddr = -1;
    private tx: number[] = [];
    private rx: number[] = [];
    constructor(bus: unknown = 0) {
      this.bus = toNum(bus);
    }
    begin(sda?: unknown, scl?: unknown, freq?: unknown) {
      if (sda !== undefined && scl !== undefined && toNum(sda) >= 0 && toNum(scl) >= 0) {
        this.sda = P(sda);
        this.scl = P(scl);
      }
      if (freq !== undefined) this.clock = toNum(freq);
      if (this.bus === 0) i2cPins = { sda: this.sda, scl: this.scl };
      if (this.bus !== 0 && !this.sda) warnOnce(`wire${this.bus}`, `Wire${this.bus}.begin() needs its pins on this board, e.g. Wire${this.bus}.begin(SDA_PIN, SCL_PIN, 100000)`);
      return true;
    }
    end() {}
    setClock(hz: unknown) {
      this.clock = toNum(hz);
    }
    getClock() {
      return this.clock;
    }
    setTimeOut() {}
    setTimeout() {}
    /** Everything answering on this bus: the library-driven devices plus raw-register IMUs. */
    private devices() {
      if (this.bus !== 0 && !this.sda) return [];
      const sda = this.sda;
      const scl = this.scl;
      const out: { id: string; type: string; props: Record<string, unknown>; addr: number }[] = [];
      for (const d of hal.findI2CAll([...Object.keys(I2C_DEFAULT), "mpu6050"], sda, scl)) {
        const addr = d.type === "mpu6050" ? (hal.partSupply(d.id, "AD0", "GND") > 1.5 ? 0x69 : 0x68) : parseInt(String(d.props.address ?? I2C_DEFAULT[d.type]), 16);
        out.push({ ...d, addr });
      }
      for (let i = 0; i < out.length; i++)
        for (let j = i + 1; j < out.length; j++)
          if (out[i].addr === out[j].addr)
            warnOnce(`i2cdup${this.bus}${out[i].addr}`, `Two devices answer at 0x${out[i].addr.toString(16)} on ${this.bus ? `Wire${this.bus}` : "Wire"} — give one MPU6050 its other address (AD0 to 3V3 → 0x69)`);
      return out;
    }
    beginTransmission(addr: unknown) {
      this.txAddr = toNum(addr) & 0x7f;
      this.tx = [];
    }
    write(v: unknown, len?: unknown) {
      if (typeof v === "string") {
        for (const ch of v) this.tx.push(ch.charCodeAt(0) & 0xff);
        return v.length;
      }
      if (v && typeof v === "object" && "length" in (v as object)) {
        const arr = v as ArrayLike<number>;
        const n = len === undefined ? arr.length : Math.min(arr.length, toNum(len));
        for (let i = 0; i < n; i++) this.tx.push(toNum(arr[i]) & 0xff);
        return n;
      }
      this.tx.push(toNum(v) & 0xff);
      return 1;
    }
    endTransmission(_stop?: unknown) {
      const addr = this.txAddr;
      const bytes = this.tx;
      this.txAddr = -1;
      this.tx = [];
      const dev = this.devices().find((d) => d.addr === addr);
      if (!dev) return 2; // address NACK
      if (dev.type === "mpu6050" && bytes.length) {
        const st = mpuState(dev.id);
        st.ptr = bytes[0] & 0x7f;
        for (let i = 1; i < bytes.length; i++) {
          mpuWrite(st, st.ptr, bytes[i]);
          st.ptr = (st.ptr + 1) & 0x7f;
        }
      }
      return 0;
    }
    requestFrom(addr: unknown, qty: unknown, _stop?: unknown) {
      const a = toNum(addr) & 0x7f;
      const n = Math.max(0, Math.min(128, toNum(qty)));
      this.rx = [];
      const dev = this.devices().find((d) => d.addr === a);
      if (!dev) return 0;
      if (dev.type === "mpu6050") {
        const st = mpuState(dev.id);
        if (st.ptr <= 0x48 && st.ptr + n > 0x3b) mpuSample(dev, st);
        for (let i = 0; i < n; i++) {
          this.rx.push(st.regs[st.ptr]);
          st.ptr = (st.ptr + 1) & 0x7f;
        }
      } else for (let i = 0; i < n; i++) this.rx.push(0);
      return n;
    }
    available() {
      return this.rx.length;
    }
    read() {
      return this.rx.length ? this.rx.shift()! : -1;
    }
    peek() {
      return this.rx.length ? this.rx[0] : -1;
    }
    flush() {}
  }
  const Wire = new TwoWire(0);
  const Wire1 = new TwoWire(1);

  const analogReadCounts = (pinId: string) => {
    const v = hal.readVolts(pinId);
    const max = 2 ** adcBits - 1;
    let frac: number;
    if (board.family === "esp32") frac = (v - 0.075) / (3.12 - 0.075);
    else frac = v / board.adcVref;
    frac = Math.max(0, Math.min(1, frac));
    const noise = (Math.random() - 0.5) * (board.family === "esp32" ? 6 : 1.2) * (max / 4095) * (board.family === "esp32" ? 1 : 4);
    return Math.max(0, Math.min(max, Math.round(frac * max + noise)));
  };

  const g: Record<string, unknown> = {
    // constants
    HIGH: 1,
    LOW: 0,
    INPUT: "INPUT",
    OUTPUT: "OUTPUT",
    INPUT_PULLUP: "INPUT_PULLUP",
    INPUT_PULLDOWN: "INPUT_PULLDOWN",
    RISING: "RISING",
    FALLING: "FALLING",
    CHANGE: "CHANGE",
    DEC: 10,
    HEX: 16,
    OCT: 8,
    BIN: 2,
    LSBFIRST: 0,
    MSBFIRST: 1,
    PI: Math.PI,
    HALF_PI: Math.PI / 2,
    TWO_PI: Math.PI * 2,
    DEG_TO_RAD: Math.PI / 180,
    RAD_TO_DEG: 180 / Math.PI,
    DHT11: 11,
    DHT21: 21,
    DHT22: 22,
    AM2301: 21,
    AM2302: 22,
    NEO_GRB: 0x52,
    NEO_RGB: 0x06,
    NEO_GRBW: 0xd2,
    NEO_KHZ800: 0,
    NEO_KHZ400: 0x100,
    WL_CONNECTED: 3,
    WL_DISCONNECTED: 6,
    WL_IDLE_STATUS: 0,
    WL_NO_SSID_AVAIL: 1,
    WL_CONNECT_FAILED: 4,
    WIFI_STA: 1,
    WIFI_AP: 2,
    WIFI_AP_STA: 3,
    ADC_0db: 0,
    ADC_2_5db: 1,
    ADC_6db: 2,
    ADC_11db: 3,
    ...board.constants,
    // casts & helpers used by the transpiler
    __i8: (x: unknown) => wrap(x, 8, true),
    __u8: (x: unknown) => wrap(x, 8, false),
    __i16: (x: unknown) => wrap(x, 16, true),
    __u16: (x: unknown) => wrap(x, 16, false),
    __i32: (x: unknown) => wrap(x, 32, true),
    __u32: (x: unknown) => wrap(x, 32, false),
    __trunc: (x: unknown) => Math.trunc(toNum(x)),
    __bool: (x: unknown) => !!toNum(x),
    __char: (x: unknown) => (x instanceof Char ? x : typeof x === "string" ? __ch(x.charCodeAt(0) || 0) : __ch(toNum(x))),
    __ch,
    __num: (x: unknown) => (x instanceof Char ? x.code : x),
    __String: (x: unknown = "", f?: unknown) => printable(x, f),
    __cat: (a: unknown, b: unknown) => String(a) + (b instanceof Char ? b.toString() : printable(b)),
    __arr: (...dims: unknown[]) => {
      const make = (d: number[]): unknown[] => (d.length === 1 ? new Array(d[0]).fill(0) : Array.from({ length: d[0] }, () => make(d.slice(1))));
      return make(dims.map(toNum));
    },
    __sizeof: (x: unknown) => (Array.isArray(x) ? x.length : typeof x === "string" ? x.length + 1 : 1),
    __sizeofT: (t: string) => ({ char: 1, byte: 1, bool: 1, int: board.intBits / 8, long: 4, float: 4, double: board.family === "avr" ? 4 : 8 } as Record<string, number>)[t] ?? 4,
    __y: () => hal.yieldNow(),
    F: (s: unknown) => s,
    // timing
    millis: () => Math.floor(hal.nowMs()),
    micros: () => Math.floor(hal.nowMs() * 1000),
    delay: (ms: unknown) => hal.sleep(Math.max(0, toNum(ms))),
    // advances simulated time too, so bit-banged step pulses and µs timing keep their rate
    delayMicroseconds: (us: unknown) => hal.sleep(Math.max(0, toNum(us)) / 1000),
    yield: () => hal.yieldNow(true),
    // digital / analog
    pinMode: (p: unknown, mode: unknown) => {
      const id = P(p);
      if (!id) return;
      const pin = board.pins.find((x) => x.id === id);
      if (pin?.inputOnly && mode === "OUTPUT") warnOnce(`io${id}`, `GPIO${pin.gpio} is input-only on the ESP32 — it cannot be an OUTPUT`);
      if (pin?.inputOnly && (mode === "INPUT_PULLUP" || mode === "INPUT_PULLDOWN")) warnOnce(`pu${id}`, `GPIO${pin.gpio} has no internal pull resistors`);
      hal.setMode(id, (pin?.inputOnly && mode !== "INPUT" ? "INPUT" : mode) as never);
    },
    digitalWrite: (p: unknown, v: unknown) => {
      const id = P(p);
      if (!id) return;
      const mode = hal.getMode(id);
      if (mode === "INPUT" || mode === "INPUT_PULLUP") {
        // digitalWrite on an input toggles the pull-up on AVR
        if (board.family === "avr") hal.setMode(id, toNum(v) ? "INPUT_PULLUP" : "INPUT");
        return;
      }
      if (mode === undefined) warnOnce(`pm${id}`, `digitalWrite(${String(p)}) before pinMode(${String(p)}, OUTPUT)`);
      hal.writeDigital(id, toNum(v) ? 1 : 0);
    },
    digitalRead: (p: unknown) => {
      const id = P(p);
      return id ? hal.readDigital(id) : 0;
    },
    analogRead: (p: unknown) => {
      const id = P(p);
      if (!id) return 0;
      const pin = board.pins.find((x) => x.id === id);
      if (pin && !pin.caps.includes("adc")) {
        warnOnce(`adc${id}`, `${pin.label} is not an analog input on ${board.short}`);
        return 0;
      }
      return analogReadCounts(id);
    },
    analogReadMilliVolts: (p: unknown) => {
      const id = P(p);
      return id ? Math.round(hal.readVolts(id) * 1000) : 0;
    },
    analogReadResolution: (b: unknown) => {
      adcBits = toNum(b);
    },
    analogWriteResolution: (b: unknown) => {
      pwmBits = toNum(b);
    },
    analogSetAttenuation: () => undefined,
    analogSetPinAttenuation: () => undefined,
    analogReference: () => undefined,
    analogWrite: (p: unknown, v: unknown) => {
      const id = P(p);
      if (!id) return;
      const pin = board.pins.find((x) => x.id === id);
      if (pin && !pin.caps.includes("pwm")) warnOnce(`pwm${id}`, `${pin.label} does not support PWM on ${board.short} — analogWrite acts like digitalWrite`);
      const max = 2 ** pwmBits - 1;
      const duty = Math.max(0, Math.min(1, toNum(v) / max));
      if (pin && !pin.caps.includes("pwm")) hal.writeDigital(id, duty >= 0.5 ? 1 : 0);
      else hal.writePwm(id, duty, board.family === "avr" ? 490 : 1000);
    },
    dacWrite: (p: unknown, v: unknown) => {
      const id = P(p);
      if (id) hal.writeDac(id, (Math.max(0, Math.min(255, toNum(v))) / 255) * 3.3);
    },
    // ESP32 LEDC (core 2.x and 3.x)
    ledcSetup: (ch: unknown, freq: unknown, bits: unknown) => {
      ledcChannels.set(toNum(ch), { freq: toNum(freq), bits: toNum(bits) });
      return toNum(freq);
    },
    ledcAttachPin: (p: unknown, ch: unknown) => {
      const c = ledcChannels.get(toNum(ch)) ?? { freq: 5000, bits: 8 };
      c.pin = P(p);
      ledcChannels.set(toNum(ch), c);
      if (c.pin) hal.setMode(c.pin, "OUTPUT");
    },
    ledcAttach: (p: unknown, freq: unknown, bits: unknown) => {
      const id = P(p);
      if (id) {
        ledcPins.set(id, { freq: toNum(freq), bits: toNum(bits) });
        hal.setMode(id, "OUTPUT");
      }
      return true;
    },
    ledcAttachChannel: (p: unknown, freq: unknown, bits: unknown, ch: unknown) => {
      const id = P(p);
      ledcChannels.set(toNum(ch), { pin: id, freq: toNum(freq), bits: toNum(bits) });
      if (id) hal.setMode(id, "OUTPUT");
      return true;
    },
    ledcWrite: (chOrPin: unknown, duty: unknown) => {
      const n = toNum(chOrPin);
      const viaPin = (() => {
        const id = hal.pin(n)?.id;
        return id && ledcPins.has(id) ? { id, ...ledcPins.get(id)! } : undefined;
      })();
      const ch = ledcChannels.get(n);
      const target = viaPin ?? (ch?.pin ? { id: ch.pin, freq: ch.freq, bits: ch.bits } : undefined);
      if (!target) return;
      const d = Math.max(0, Math.min(1, toNum(duty) / (2 ** target.bits - 1)));
      if (target.freq > 30 && target.freq < 400) hal.writeServo(target.id, (d * 1e6) / target.freq);
      else hal.writePwm(target.id, d, target.freq);
    },
    ledcWriteTone: (chOrPin: unknown, freq: unknown) => {
      const n = toNum(chOrPin);
      const id = ledcChannels.get(n)?.pin ?? hal.pin(n)?.id;
      if (id) hal.writeTone(id, toNum(freq));
    },
    ledcDetachPin: () => undefined,
    ledcDetach: () => undefined,
    tone: (p: unknown, f: unknown, d?: unknown) => {
      const id = P(p);
      if (id) {
        hal.setMode(id, "OUTPUT");
        hal.writeTone(id, toNum(f), d === undefined ? undefined : toNum(d));
      }
    },
    noTone: (p: unknown) => {
      const id = P(p);
      if (id) hal.writeTone(id, 0);
    },
    pulseIn: (p: unknown, level: unknown = 1, timeout: unknown = 1_000_000) => {
      const id = P(p);
      if (!id) return 0;
      const sonar = hal.findPart(id, ["hc-sr04"]);
      if (sonar && sonar.pin === "ECHO") {
        if (hal.partSupply(sonar.id, "VCC", "GND") < 4.3) return 0;
        if (!hal.trigFired(sonar.id, "TRIG")) return 0;
        const d = hal.env().distance;
        if (d > 400 || d < 2) return d > 400 ? 0 : 116;
        const us = Math.round(d * 58.3 * (1 + (Math.random() - 0.5) * 0.004));
        return us > toNum(timeout) ? 0 : us;
      }
      void level;
      return 0;
    },
    shiftOut: () => undefined,
    attachInterrupt: (p: unknown, fn: () => unknown, mode: unknown) => {
      const id = P(p);
      if (id) hal.attachInterrupt(id, fn, String(mode) as "RISING");
    },
    detachInterrupt: (p: unknown) => {
      const id = P(p);
      if (id) hal.detachInterrupt(id);
    },
    digitalPinToInterrupt: (p: unknown) => p,
    interrupts: () => undefined,
    noInterrupts: () => undefined,
    touchRead: () => 72 + Math.round(Math.random() * 3),
    hallRead: () => Math.round((Math.random() - 0.5) * 20),
    temperatureRead: () => hal.env().temperature + 18,
    // math
    map: (x: unknown, a: unknown, b: unknown, c: unknown, d: unknown) => {
      const [X, A, B, C, D] = [x, a, b, c, d].map(toNum);
      if (B === A) return C;
      return Math.trunc(((X - A) * (D - C)) / (B - A) + C);
    },
    constrain: (x: unknown, a: unknown, b: unknown) => Math.max(toNum(a), Math.min(toNum(b), toNum(x))),
    min: (a: unknown, b: unknown) => Math.min(toNum(a), toNum(b)),
    max: (a: unknown, b: unknown) => Math.max(toNum(a), toNum(b)),
    abs: (x: unknown) => Math.abs(toNum(x)),
    fabs: (x: unknown) => Math.abs(toNum(x)),
    sq: (x: unknown) => toNum(x) ** 2,
    sqrt: Math.sqrt,
    pow: Math.pow,
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    asin: Math.asin,
    acos: Math.acos,
    atan: Math.atan,
    atan2: Math.atan2,
    exp: Math.exp,
    log: Math.log,
    log10: Math.log10,
    floor: Math.floor,
    ceil: Math.ceil,
    round: Math.round,
    isnan: Number.isNaN,
    isinf: (x: number) => !Number.isFinite(x) && !Number.isNaN(x),
    random: (a: unknown, b?: unknown) => (b === undefined ? Math.floor(Math.random() * toNum(a)) : toNum(a) + Math.floor(Math.random() * (toNum(b) - toNum(a)))),
    randomSeed: () => undefined,
    esp_random: () => (Math.random() * 2 ** 32) >>> 0,
    bitRead: (x: unknown, n: unknown) => (toNum(x) >> toNum(n)) & 1,
    bitSet: (x: unknown, n: unknown) => toNum(x) | (1 << toNum(n)),
    bitClear: (x: unknown, n: unknown) => toNum(x) & ~(1 << toNum(n)),
    bitWrite: (x: unknown, n: unknown, b: unknown) => (toNum(b) ? toNum(x) | (1 << toNum(n)) : toNum(x) & ~(1 << toNum(n))),
    bit: (n: unknown) => 1 << toNum(n),
    lowByte: (x: unknown) => toNum(x) & 0xff,
    highByte: (x: unknown) => (toNum(x) >> 8) & 0xff,
    dtostrf: (v: unknown, w: unknown, p: unknown) => toNum(v).toFixed(toNum(p)).padStart(toNum(w)),
    sprintf: (_buf: unknown, fmt: unknown, ...a: unknown[]) => formatC(String(fmt), a),
    snprintf: (_buf: unknown, _n: unknown, fmt: unknown, ...a: unknown[]) => formatC(String(fmt), a),
    // objects
    Serial: truthySerial,
    Serial1: truthySerial,
    Serial2: truthySerial,
    Wire,
    Wire1,
    TwoWire,
    WiFi,
    WiFiClient,
    WiFiClientSecure,
    IPAddress,
    PubSubClient,
    Servo,
    AccelStepper,
    ESP32PWM: class {
      static allocateTimer() {}
    },
    DHT,
    LiquidCrystal_I2C,
    Adafruit_BME280,
    Adafruit_BMP280: Adafruit_BME280,
    BH1750,
    OneWire,
    DallasTemperature,
    DEVICE_DISCONNECTED_C: -127,
    BMP280_ADDRESS_ALT: 0x76,
    BMP280_ADDRESS: 0x77,
    Adafruit_NeoPixel,
    HTTPClient: class {
      begin() {
        return true;
      }
      GET() {
        hal.warn("HTTPClient: HTTP requests are not simulated — use MQTT export instead");
        return -1;
      }
      POST() {
        return -1;
      }
      getString() {
        return "";
      }
      end() {}
    },
    Preferences: class {
      store = new Map<string, unknown>();
      begin() {
        return true;
      }
      end() {}
      putInt(k: string, v: unknown) {
        this.store.set(k, v);
      }
      getInt(k: string, d: unknown = 0) {
        return this.store.get(k) ?? d;
      }
      putFloat(k: string, v: unknown) {
        this.store.set(k, v);
      }
      getFloat(k: string, d: unknown = 0) {
        return this.store.get(k) ?? d;
      }
      putString(k: string, v: unknown) {
        this.store.set(k, v);
      }
      getString(k: string, d: unknown = "") {
        return this.store.get(k) ?? d;
      }
      clear() {
        this.store.clear();
      }
    },
    ESP: {
      restart: () => {
        throw STOP;
      },
      getChipModel: () => "ESP32-D0WD-V3",
      getFreeHeap: () => 281_000 - Math.round(Math.random() * 400),
      getCpuFreqMHz: () => 240,
      getEfuseMac: () => 0x24_6f_28_ab_cd_ef,
    },
    __startTime: startTime,
  };
  return g;
}

export function topicMatch(filter: string, topic: string) {
  const f = filter.split("/");
  const t = topic.split("/");
  for (let i = 0; i < f.length; i++) {
    if (f[i] === "#") return true;
    if (f[i] !== "+" && f[i] !== t[i]) return false;
  }
  return f.length === t.length;
}

export { formatC, printable };

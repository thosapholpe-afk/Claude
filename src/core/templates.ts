import { BOARDS, getBoard } from "./boards";
import { conveyorSortProgram, forwardReverseProgram, springRollProgram, pneumaticCycleProgram, rung, selectorTimerProgram, serialiseLadder, startStopProgram } from "./plc";
import { BOARD_ID, endpointPos, pinRoleOf } from "./circuit";
import { defaultScenarioState } from "./env";
import { getPart } from "./parts";
import { choosePin, choosePowerPin, chooseGnd, newId, WIRE_COLORS } from "./wiring";
import type { BoardDef, BoardPin, Cap, Lang, PartInstance, Project, Wire } from "./types";

export interface PinRef {
  id: string;
  gpio: number;
  label: string;
  /** Arduino pin expression (e.g. "A0" on Uno analog pins, otherwise the GPIO number). */
  ard: string;
}

type CodeGen = (p: Record<string, PinRef>, b: BoardDef) => string;

export interface Template {
  id: string;
  name: string;
  thai: string;
  description: string;
  icon: string;
  boards?: string[];
  scenario?: string;
  scenarioParams?: Record<string, number | string>;
  parts: { id: string; type: string; label: string; dx: number; dy: number; rot?: 0 | 90 | 180 | 270; props?: PartInstance["props"] }[];
  /** [part.pin, token]. Tokens: @gnd @5v @3v3 @logic @<cap>:<name> or another part.pin */
  wiring: [string, string][];
  code: Partial<Record<Lang, CodeGen>>;
}

/** Boards with at least `n` analog inputs (the Pi 4 has none). */
const withAdc = (n = 1) => BOARDS.filter((b) => b.pins.filter((p) => p.caps.includes("adc")).length >= n).map((b) => b.id);
const MCU_BOARDS = BOARDS.filter((b) => b.family !== "bcm2711").map((b) => b.id);
const WIFI_MCUS = BOARDS.filter((b) => b.wifi && b.family !== "bcm2711").map((b) => b.id);

const servoInclude = (b: BoardDef) => (b.family === "esp32" ? "#include <ESP32Servo.h>" : "#include <Servo.h>");

export const TEMPLATES: Template[] = [
  {
    id: "blink",
    name: "Blink an LED",
    thai: "ไฟกะพริบ",
    description: "The hello-world of hardware: an LED and a resistor on one GPIO.",
    icon: "lightbulb",
    parts: [
      { id: "L1", type: "led", label: "LED1", dx: 30, dy: 0, props: { color: "red" } },
      { id: "R1", type: "resistor", label: "R1", dx: 14, dy: 18, props: { ohms: 220 } },
    ],
    wiring: [
      ["R1.1", "@digital:led"],
      ["R1.2", "L1.A"],
      ["L1.C", "@gnd"],
    ],
    code: {
      arduino: (p) => `// Blink — LED on ${p.led.label}
const int LED_PIN = ${p.led.ard};

void setup() {
  pinMode(LED_PIN, OUTPUT);
  Serial.begin(115200);
}

void loop() {
  digitalWrite(LED_PIN, HIGH);
  Serial.println("LED on");
  delay(500);
  digitalWrite(LED_PIN, LOW);
  Serial.println("LED off");
  delay(500);
}
`,
      micropython: (p) => `# Blink — LED on ${p.led.label}
from machine import Pin
import utime

led = Pin(${p.led.gpio}, Pin.OUT)

while True:
    led.toggle()
    print("LED", led.value())
    utime.sleep_ms(500)
`,
      python: (p) => `# Blink — LED on ${p.led.label} (BCM ${p.led.gpio})
from gpiozero import LED
from time import sleep

led = LED(${p.led.gpio})

while True:
    led.on()
    print("LED on")
    sleep(0.5)
    led.off()
    print("LED off")
    sleep(0.5)
`,
    },
  },
  {
    id: "servo-sg90",
    name: "Servo SG90 sweep",
    thai: "เซอร์โว SG90 กวาด",
    description: "Sweep a 9 g servo from 0° to 180° and back.",
    icon: "rotate",
    parts: [{ id: "S1", type: "servo-sg90", label: "SERVO1", dx: 24, dy: 0 }],
    wiring: [
      ["S1.GND", "@gnd"],
      ["S1.V", "@5v"],
      ["S1.SIG", "@pwm:servo"],
    ],
    code: {
      arduino: (p, b) => `${servoInclude(b)}

Servo servo;
const int SERVO_PIN = ${p.servo.ard};

void setup() {
  Serial.begin(115200);
  servo.attach(SERVO_PIN, 544, 2400);
}

void loop() {
  for (int a = 0; a <= 180; a += 2) {
    servo.write(a);
    delay(15);
  }
  Serial.println("reached 180");
  for (int a = 180; a >= 0; a -= 2) {
    servo.write(a);
    delay(15);
  }
  Serial.println("back to 0");
}
`,
      micropython: (p) => `# SG90 on ${p.servo.label} — 50 Hz PWM, 0.5–2.4 ms pulse
from machine import Pin, PWM
import utime

servo = PWM(Pin(${p.servo.gpio}))
servo.freq(50)

def angle(deg):
    us = 544 + deg * (2400 - 544) / 180
    servo.duty_ns(int(us * 1000))

while True:
    for a in range(0, 181, 2):
        angle(a)
        utime.sleep_ms(15)
    for a in range(180, -1, -2):
        angle(a)
        utime.sleep_ms(15)
`,
      python: (p) => `# SG90 on BCM ${p.servo.gpio}
from gpiozero import AngularServo
from time import sleep

servo = AngularServo(${p.servo.gpio}, min_angle=0, max_angle=180, min_pulse_width=0.544/1000, max_pulse_width=2.4/1000)

while True:
    for a in range(0, 181, 5):
        servo.angle = a
        sleep(0.03)
    for a in range(180, -1, -5):
        servo.angle = a
        sleep(0.03)
`,
    },
  },
  {
    id: "servo-mg996r",
    name: "MG996R + knob",
    thai: "เซอร์โว MG996R คุมด้วยโพเทนชิโอ",
    description: "A potentiometer sets the angle of a high-torque MG996R servo.",
    icon: "gauge",
    boards: withAdc(1),
    parts: [
      { id: "S1", type: "servo-mg996r", label: "SERVO1", dx: 26, dy: -4 },
      { id: "P1", type: "pot", label: "POT1", dx: 26, dy: 30, props: { position: 0.3 } },
    ],
    wiring: [
      ["S1.GND", "@gnd"],
      ["S1.V", "@5v"],
      ["S1.SIG", "@pwm:servo"],
      ["P1.1", "@logic"],
      ["P1.W", "@adc:pot"],
      ["P1.2", "@gnd"],
    ],
    code: {
      arduino: (p, b) => `${servoInclude(b)}

Servo servo;
const int SERVO_PIN = ${p.servo.ard};
const int POT_PIN = ${p.pot.ard};

void setup() {
  Serial.begin(115200);
  servo.attach(SERVO_PIN, 544, 2400);
}

void loop() {
  int raw = analogRead(POT_PIN);
  int angle = map(raw, 0, ${b.family === "esp32" ? 4095 : 1023}, 0, 180);
  servo.write(angle);
  Serial.print("pot:");
  Serial.print(raw);
  Serial.print(",angle:");
  Serial.println(angle);
  delay(20);
}
`,
      micropython: (p) => `from machine import Pin, PWM, ADC
import utime

servo = PWM(Pin(${p.servo.gpio}))
servo.freq(50)
pot = ADC(${p.pot.gpio})

while True:
    raw = pot.read_u16()
    angle = raw * 180 // 65535
    servo.duty_ns(int((544 + angle * 1856 / 180) * 1000))
    print("pot:{},angle:{}".format(raw, angle))
    utime.sleep_ms(20)
`,
    },
  },
  {
    id: "traffic-light",
    name: "Traffic light",
    thai: "ไฟจราจร",
    description: "Red, yellow and green LEDs cycling like a crossing.",
    icon: "traffic",
    parts: [
      { id: "L1", type: "led", label: "RED", dx: 26, dy: -6, props: { color: "red" } },
      { id: "L2", type: "led", label: "YELLOW", dx: 36, dy: -6, props: { color: "yellow" } },
      { id: "L3", type: "led", label: "GREEN", dx: 46, dy: -6, props: { color: "green" } },
    ],
    wiring: [
      ["L1.A", "@digital:red"],
      ["L2.A", "@digital:yellow"],
      ["L3.A", "@digital:green"],
      ["L1.C", "@gnd"],
      ["L2.C", "@gnd"],
      ["L3.C", "@gnd"],
    ],
    code: {
      arduino: (p) => `const int RED = ${p.red.ard}, YELLOW = ${p.yellow.ard}, GREEN = ${p.green.ard};

void light(int r, int y, int g) {
  digitalWrite(RED, r);
  digitalWrite(YELLOW, y);
  digitalWrite(GREEN, g);
}

void setup() {
  pinMode(RED, OUTPUT);
  pinMode(YELLOW, OUTPUT);
  pinMode(GREEN, OUTPUT);
}

void loop() {
  light(HIGH, LOW, LOW);  delay(3000);
  light(HIGH, HIGH, LOW); delay(800);
  light(LOW, LOW, HIGH);  delay(3000);
  light(LOW, HIGH, LOW);  delay(1000);
}
`,
      micropython: (p) => `from machine import Pin
import utime

red, yellow, green = Pin(${p.red.gpio}, Pin.OUT), Pin(${p.yellow.gpio}, Pin.OUT), Pin(${p.green.gpio}, Pin.OUT)

def light(r, y, g):
    red.value(r)
    yellow.value(y)
    green.value(g)

while True:
    light(1, 0, 0); utime.sleep(3)
    light(1, 1, 0); utime.sleep(0.8)
    light(0, 0, 1); utime.sleep(3)
    light(0, 1, 0); utime.sleep(1)
`,
      python: (p) => `from gpiozero import LED
from time import sleep

red, yellow, green = LED(${p.red.gpio}), LED(${p.yellow.gpio}), LED(${p.green.gpio})

def light(r, y, g):
    red.value, yellow.value, green.value = r, y, g

while True:
    light(1, 0, 0); sleep(3)
    light(1, 1, 0); sleep(0.8)
    light(0, 0, 1); sleep(3)
    light(0, 1, 0); sleep(1)
`,
    },
  },
  {
    id: "flame-alarm",
    name: "Fire alarm",
    thai: "สัญญาณเตือนไฟไหม้",
    description: "IR flame sensor triggers a buzzer and a flashing LED. Try it in the burning-building scenario.",
    icon: "flame",
    scenario: "building-fire",
    parts: [
      { id: "F1", type: "flame", label: "FLAME1", dx: 24, dy: -10 },
      { id: "B1", type: "buzzer", label: "BZ1", dx: 28, dy: 18 },
      { id: "L1", type: "led", label: "LED1", dx: 50, dy: 18, props: { color: "red" } },
    ],
    wiring: [
      ["F1.VCC", "@logic"],
      ["F1.GND", "@gnd"],
      ["F1.DO", "@digital:flame_do"],
      ["F1.AO", "@adc?:flame_ao"],
      ["B1.P", "@digital:buzzer"],
      ["B1.N", "@gnd"],
      ["L1.A", "@digital:led"],
      ["L1.C", "@gnd"],
    ],
    code: {
      arduino: (p, b) => `// Fire alarm — flame sensor DO goes LOW when it sees fire
const int FLAME_DO = ${p.flame_do.ard};
${p.flame_ao ? `const int FLAME_AO = ${p.flame_ao.ard};` : ""}
const int BUZZER = ${p.buzzer.ard};
const int LED = ${p.led.ard};

void setup() {
  Serial.begin(115200);
  pinMode(FLAME_DO, INPUT);
  pinMode(BUZZER, OUTPUT);
  pinMode(LED, OUTPUT);
}

void loop() {
  bool fire = digitalRead(FLAME_DO) == LOW;
${p.flame_ao ? `  int ir = analogRead(FLAME_AO);
  Serial.print("ir:");
  Serial.print(ir);
  Serial.print(",fire:");
  Serial.println(fire ? ${b.family === "esp32" ? 4095 : 1023} : 0);` : `  Serial.println(fire ? "FIRE!" : "clear");`}
  if (fire) {
    digitalWrite(BUZZER, HIGH);
    digitalWrite(LED, (millis() / 150) % 2);
  } else {
    digitalWrite(BUZZER, LOW);
    digitalWrite(LED, LOW);
  }
  delay(50);
}
`,
      micropython: (p) => `from machine import Pin${p.flame_ao ? ", ADC" : ""}
import utime

flame = Pin(${p.flame_do.gpio}, Pin.IN)
${p.flame_ao ? `ir = ADC(${p.flame_ao.gpio})` : ""}
buzzer = Pin(${p.buzzer.gpio}, Pin.OUT)
led = Pin(${p.led.gpio}, Pin.OUT)

while True:
    fire = flame.value() == 0
${p.flame_ao ? `    print("ir:{},fire:{}".format(ir.read_u16(), 65535 if fire else 0))` : `    print("FIRE!" if fire else "clear")`}
    buzzer.value(1 if fire else 0)
    led.value((utime.ticks_ms() // 150) % 2 if fire else 0)
    utime.sleep_ms(50)
`,
      python: (p) => `from gpiozero import DigitalInputDevice, Buzzer, LED
from time import sleep

flame = DigitalInputDevice(${p.flame_do.gpio})
buzzer = Buzzer(${p.buzzer.gpio})
led = LED(${p.led.gpio})

while True:
    fire = flame.value == 0
    print("FIRE!" if fire else "clear")
    if fire:
        buzzer.on()
        led.toggle()
    else:
        buzzer.off()
        led.off()
    sleep(0.15)
`,
    },
  },
  {
    id: "water-leak",
    name: "Water leak detector",
    thai: "ตรวจจับน้ำรั่ว / น้ำท่วม",
    description: "Water level sensor plus buzzer. Run it in the flood scenario.",
    icon: "droplets",
    boards: withAdc(1),
    scenario: "flood",
    parts: [
      { id: "W1", type: "water", label: "WATER1", dx: 26, dy: -20 },
      { id: "B1", type: "buzzer", label: "BZ1", dx: 54, dy: 10 },
    ],
    wiring: [
      ["W1.VCC", "@logic"],
      ["W1.GND", "@gnd"],
      ["W1.S", "@adc:water"],
      ["B1.P", "@digital:buzzer"],
      ["B1.N", "@gnd"],
    ],
    code: {
      arduino: (p, b) => `const int WATER = ${p.water.ard};
const int BUZZER = ${p.buzzer.ard};
const int LIMIT = ${b.family === "esp32" ? 1200 : 300};

void setup() {
  Serial.begin(115200);
  pinMode(BUZZER, OUTPUT);
}

void loop() {
  int level = analogRead(WATER);
  Serial.print("level:");
  Serial.println(level);
  digitalWrite(BUZZER, level > LIMIT ? HIGH : LOW);
  delay(100);
}
`,
      micropython: (p) => `from machine import Pin, ADC
import utime

water = ADC(${p.water.gpio})
buzzer = Pin(${p.buzzer.gpio}, Pin.OUT)

while True:
    level = water.read_u16()
    print("level:", level)
    buzzer.value(1 if level > 20000 else 0)
    utime.sleep_ms(100)
`,
    },
  },
  {
    id: "ultrasonic",
    name: "Ultrasonic distance",
    thai: "วัดระยะอัลตราโซนิก",
    description: "HC-SR04 measures distance; LED lights when something comes within 50 cm.",
    icon: "radar",
    scenario: "intruder",
    parts: [
      { id: "U1", type: "hc-sr04", label: "SONAR1", dx: 24, dy: -12 },
      { id: "L1", type: "led", label: "LED1", dx: 60, dy: 20, props: { color: "green" } },
    ],
    wiring: [
      ["U1.VCC", "@5v"],
      ["U1.GND", "@gnd"],
      ["U1.TRIG", "@digital:trig"],
      ["U1.ECHO", "@digital:echo"],
      ["L1.A", "@digital:led"],
      ["L1.C", "@gnd"],
    ],
    code: {
      arduino: (p) => `const int TRIG = ${p.trig.ard};
const int ECHO = ${p.echo.ard};
const int LED = ${p.led.ard};

void setup() {
  Serial.begin(115200);
  pinMode(TRIG, OUTPUT);
  pinMode(ECHO, INPUT);
  pinMode(LED, OUTPUT);
}

void loop() {
  digitalWrite(TRIG, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG, LOW);
  long duration = pulseIn(ECHO, HIGH, 30000);
  float cm = duration / 58.3;
  Serial.print("distance_cm:");
  Serial.println(cm);
  digitalWrite(LED, cm > 0 && cm < 50 ? HIGH : LOW);
  delay(100);
}
`,
      micropython: (p) => `from machine import Pin, time_pulse_us
import utime

trig = Pin(${p.trig.gpio}, Pin.OUT)
echo = Pin(${p.echo.gpio}, Pin.IN)
led = Pin(${p.led.gpio}, Pin.OUT)

def distance_cm():
    trig.value(0)
    utime.sleep_us(2)
    trig.value(1)
    utime.sleep_us(10)
    trig.value(0)
    t = time_pulse_us(echo, 1, 30000)
    return t / 58.3 if t > 0 else -1

while True:
    cm = distance_cm()
    print("distance_cm:", cm)
    led.value(1 if 0 < cm < 50 else 0)
    utime.sleep_ms(100)
`,
      python: (p) => `from gpiozero import DistanceSensor, LED
from time import sleep

sensor = DistanceSensor(echo=${p.echo.gpio}, trigger=${p.trig.gpio}, max_distance=4)
led = LED(${p.led.gpio})

while True:
    cm = sensor.distance * 100
    print(f"distance_cm:{cm:.1f}")
    led.value = 1 if cm < 50 else 0
    sleep(0.1)
`,
    },
  },
  {
    id: "pir-alarm",
    name: "Motion alarm (PIR)",
    thai: "กันขโมยด้วย PIR",
    description: "PIR motion sensor sounds a buzzer. Pairs with the intruder scenario.",
    icon: "scan",
    scenario: "intruder",
    parts: [
      { id: "P1", type: "pir", label: "PIR1", dx: 24, dy: -14 },
      { id: "B1", type: "buzzer", label: "BZ1", dx: 62, dy: 8 },
    ],
    wiring: [
      ["P1.VCC", "@5v"],
      ["P1.GND", "@gnd"],
      ["P1.OUT", "@digital:pir"],
      ["B1.P", "@digital:buzzer"],
      ["B1.N", "@gnd"],
    ],
    code: {
      arduino: (p) => `const int PIR = ${p.pir.ard};
const int BUZZER = ${p.buzzer.ard};

void setup() {
  Serial.begin(115200);
  pinMode(PIR, INPUT);
  pinMode(BUZZER, OUTPUT);
}

void loop() {
  int motion = digitalRead(PIR);
  digitalWrite(BUZZER, motion);
  Serial.println(motion ? "Motion detected!" : "...");
  delay(200);
}
`,
      micropython: (p) => `from machine import Pin
import utime

pir = Pin(${p.pir.gpio}, Pin.IN)
buzzer = Pin(${p.buzzer.gpio}, Pin.OUT)

while True:
    m = pir.value()
    buzzer.value(m)
    print("Motion detected!" if m else "...")
    utime.sleep_ms(200)
`,
      python: (p) => `from gpiozero import MotionSensor, Buzzer
from signal import pause

pir = MotionSensor(${p.pir.gpio})
buzzer = Buzzer(${p.buzzer.gpio})

def alarm():
    print("Motion detected!")
    buzzer.on()

def quiet():
    print("All clear")
    buzzer.off()

pir.when_motion = alarm
pir.when_no_motion = quiet
pause()
`,
    },
  },
  {
    id: "weather-lcd",
    name: "Weather station LCD",
    thai: "สถานีวัดอากาศ + จอ LCD",
    description: "DHT22 temperature and humidity on a 16×2 I²C display.",
    icon: "thermometer",
    boards: MCU_BOARDS,
    scenario: "cold-storage",
    parts: [
      { id: "D1", type: "dht22", label: "DHT1", dx: 26, dy: -16 },
      { id: "LCD", type: "lcd1602", label: "LCD1", dx: 48, dy: -16 },
    ],
    wiring: [
      ["D1.VCC", "@logic"],
      ["D1.GND", "@gnd"],
      ["D1.DATA", "@digital:dht"],
      ["LCD.GND", "@gnd"],
      ["LCD.VCC", "@logic"],
      ["LCD.SDA", "@sda"],
      ["LCD.SCL", "@scl"],
    ],
    code: {
      arduino: (p) => `#include <Wire.h>
#include <LiquidCrystal_I2C.h>
#include <DHT.h>

DHT dht(${p.dht.ard}, DHT22);
LiquidCrystal_I2C lcd(0x27, 16, 2);

void setup() {
  Serial.begin(115200);
  dht.begin();
  lcd.init();
  lcd.backlight();
  lcd.print("TC Weather");
  delay(1000);
}

void loop() {
  float t = dht.readTemperature();
  float h = dht.readHumidity();
  if (isnan(t) || isnan(h)) {
    Serial.println("Failed to read DHT22");
    return;
  }
  lcd.clear();
  lcd.setCursor(0, 0);
  lcd.print("Temp: ");
  lcd.print(t, 1);
  lcd.print((char)223);
  lcd.print("C");
  lcd.setCursor(0, 1);
  lcd.print("Hum:  ");
  lcd.print(h, 1);
  lcd.print(" %");
  Serial.print("temp:");
  Serial.print(t);
  Serial.print(",hum:");
  Serial.println(h);
  delay(2000);
}
`,
      micropython: (p) => `# MicroPython DHT22 → serial (LCD driver not bundled in the simulator)
from machine import Pin
import dht, utime

sensor = dht.DHT22(Pin(${p.dht.gpio}))

while True:
    sensor.measure()
    print("temp:{},hum:{}".format(sensor.temperature(), sensor.humidity()))
    utime.sleep(2)
`,
    },
  },
  {
    id: "storm-station",
    name: "Storm weather station",
    thai: "สถานีตรวจพายุ (BME280 + ฝน)",
    description: "BME280 pressure, temperature and humidity plus a rain plate. Run it in the thunderstorm scenario and watch the pressure fall.",
    icon: "cloud-lightning",
    boards: withAdc(1),
    scenario: "storm",
    parts: [
      { id: "B1", type: "bme280", label: "BME1", dx: 28, dy: -18 },
      { id: "RN", type: "rain", label: "RAIN1", dx: 26, dy: 24 },
    ],
    wiring: [
      ["B1.VCC", "@3v3"],
      ["B1.GND", "@gnd"],
      ["B1.SDA", "@sda"],
      ["B1.SCL", "@scl"],
      ["RN.VCC", "@logic"],
      ["RN.GND", "@gnd"],
      ["RN.AO", "@adc:rain"],
    ],
    code: {
      arduino: (p, b) => `#include <Wire.h>
#include <Adafruit_BME280.h>

Adafruit_BME280 bme;
const int RAIN_PIN = ${p.rain.ard};   // rain plate AO: lower = wetter

void setup() {
  Serial.begin(115200);
  if (!bme.begin(0x76)) {
    Serial.println("BME280 not found - check SDA/SCL");
  }
}

void loop() {
  float t = bme.readTemperature();
  float h = bme.readHumidity();
  float hpa = bme.readPressure() / 100.0;
  int raw = analogRead(RAIN_PIN);
  float wet = 100.0 - raw * 100.0 / ${2 ** (b.family === "esp32" ? 12 : 10) - 1}.0;

  Serial.print("temp:");
  Serial.print(t);
  Serial.print(",hum:");
  Serial.print(h);
  Serial.print(",pressure:");
  Serial.print(hpa);
  Serial.print(",rain:");
  Serial.println(wet);
  if (hpa < 995) Serial.println("Storm warning: pressure is low");
  delay(1000);
}
`,
      micropython: (p, b) => {
        const g = (id: string) => b.pins.find((x) => x.id === id)?.gpio ?? 0;
        return `from machine import Pin, I2C, ADC
import bme280, utime

i2c = I2C(0, sda=Pin(${g(b.i2c.sda)}), scl=Pin(${g(b.i2c.scl)}))
bme = bme280.BME280(i2c=i2c)
rain = ${b.family === "esp8266" ? "ADC(0)" : `ADC(Pin(${p.rain.gpio}))`}

while True:
    t, pa, h = bme.read_compensated_data()
    wet = 100 - rain.read_u16() * 100 / 65535
    print("temp:{:.2f},hum:{:.1f},pressure:{:.1f},rain:{:.0f}".format(t, h, pa / 100, wet))
    utime.sleep(1)
`;
      },
    },
  },
  {
    id: "heart-rate",
    name: "Heart-rate monitor",
    thai: "วัดชีพจร / อัตราการเต้นหัวใจ",
    description: "Pulse sensor waveform on the plotter; the LED flashes on every beat and BPM is computed from beat-to-beat time.",
    icon: "heart-pulse",
    boards: withAdc(1),
    parts: [
      { id: "PS", type: "pulse", label: "PULSE1", dx: 28, dy: -16 },
      { id: "L1", type: "led", label: "LED1", dx: 52, dy: 14, props: { color: "red" } },
      { id: "R1", type: "resistor", label: "R1", dx: 36, dy: 28, props: { ohms: 220 } },
    ],
    wiring: [
      ["PS.VCC", "@logic"],
      ["PS.GND", "@gnd"],
      ["PS.S", "@adc:pulse"],
      ["R1.1", "@digital:led"],
      ["R1.2", "L1.A"],
      ["L1.C", "@gnd"],
    ],
    code: {
      arduino: (p, b) => {
        const max = 2 ** (b.family === "esp32" ? 12 : 10) - 1;
        return `const int PULSE_PIN = ${p.pulse.ard};
const int LED_PIN = ${p.led.ard};
const int THRESHOLD = ${Math.round(max * 0.58)};   // above the waveform's resting level
const int HYSTERESIS = ${Math.round(max * 0.05)};

bool inBeat = false;
unsigned long lastBeat = 0;
int bpm = 0;

void setup() {
  Serial.begin(115200);
  pinMode(LED_PIN, OUTPUT);
}

void loop() {
  int v = analogRead(PULSE_PIN);
  if (!inBeat && v > THRESHOLD) {
    inBeat = true;
    unsigned long now = millis();
    if (lastBeat > 0) bpm = 60000UL / (now - lastBeat);
    lastBeat = now;
    digitalWrite(LED_PIN, HIGH);
  } else if (inBeat && v < THRESHOLD - HYSTERESIS) {
    inBeat = false;
    digitalWrite(LED_PIN, LOW);
  }
  Serial.print("ppg:");
  Serial.print(v);
  Serial.print(",bpm:");
  Serial.println(bpm);
  delay(20);
}
`;
      },
      micropython: (p, b) => `from machine import Pin, ADC
import utime

sensor = ${b.family === "esp8266" ? "ADC(0)" : `ADC(Pin(${p.pulse.gpio}))`}
led = Pin(${p.led.gpio}, Pin.OUT)
THRESHOLD = 38000
in_beat = False
last = 0
bpm = 0

while True:
    v = sensor.read_u16()
    if not in_beat and v > THRESHOLD:
        in_beat = True
        now = utime.ticks_ms()
        if last:
            bpm = 60000 // utime.ticks_diff(now, last)
        last = now
        led.on()
    elif in_beat and v < THRESHOLD - 3000:
        in_beat = False
        led.off()
    print("ppg:{},bpm:{}".format(v, bpm))
    utime.sleep_ms(20)
`,
    },
  },
  {
    id: "vibration-monitor",
    name: "Motor vibration monitor",
    thai: "วิเคราะห์การสั่นของมอเตอร์",
    description: "ADXL335 on a motor streams X/Y/Z at 200 Hz for the plotter, FFT and historian.",
    icon: "waves",
    boards: withAdc(3),
    scenario: "motor-vibration",
    scenarioParams: { rpm: 1480, fault: "imbalance" },
    parts: [{ id: "A1", type: "adxl335", label: "ACC1", dx: 26, dy: -8 }],
    wiring: [
      ["A1.VCC", "@3v3"],
      ["A1.GND", "@gnd"],
      ["A1.X", "@adc:ax"],
      ["A1.Y", "@adc:ay"],
      ["A1.Z", "@adc:az"],
    ],
    code: {
      arduino: (p, b) => `// ADXL335: 1.65 V at 0 g, 330 mV/g
const int AX = ${p.ax.ard}, AY = ${p.ay.ard}, AZ = ${p.az.ard};
const float VREF = ${b.family === "avr" ? "5.0" : "3.3"};
const int MAXC = ${b.family === "esp32" ? 4095 : 1023};

float g(int pin) {
  float v = analogRead(pin) * VREF / MAXC;
  return (v - 1.65) / 0.33;
}

void setup() {
  Serial.begin(115200);
}

void loop() {
  Serial.print("ax:");
  Serial.print(g(AX), 3);
  Serial.print(",ay:");
  Serial.print(g(AY), 3);
  Serial.print(",az:");
  Serial.println(g(AZ), 3);
  delay(5); // ~200 Hz
}
`,
      micropython: (p) => `from machine import ADC
import utime

ax, ay, az = ADC(${p.ax.gpio}), ADC(${p.ay.gpio}), ADC(${p.az.gpio})

def g(adc):
    v = adc.read_u16() * 3.3 / 65535
    return (v - 1.65) / 0.33

while True:
    print("ax:{:.3f},ay:{:.3f},az:{:.3f}".format(g(ax), g(ay), g(az)))
    utime.sleep_ms(5)
`,
    },
  },
  {
    id: "neopixel",
    name: "NeoPixel rainbow",
    thai: "ไฟวง NeoPixel สีรุ้ง",
    description: "Twelve WS2812B LEDs chasing a rainbow.",
    icon: "palette",
    parts: [{ id: "N1", type: "neopixel-ring", label: "RING1", dx: 26, dy: -12 }],
    wiring: [
      ["N1.VCC", "@5v"],
      ["N1.GND", "@gnd"],
      ["N1.DIN", "@digital:np"],
    ],
    code: {
      arduino: (p) => `#include <Adafruit_NeoPixel.h>

Adafruit_NeoPixel ring(12, ${p.np.ard}, NEO_GRB + NEO_KHZ800);

void setup() {
  ring.begin();
  ring.setBrightness(120);
}

void loop() {
  for (long hue = 0; hue < 65536; hue += 1024) {
    for (int i = 0; i < ring.numPixels(); i++) {
      ring.setPixelColor(i, ring.ColorHSV(hue + i * 65536L / ring.numPixels()));
    }
    ring.show();
    delay(20);
  }
}
`,
      micropython: (p) => `from machine import Pin
import neopixel, utime

np = neopixel.NeoPixel(Pin(${p.np.gpio}), 12)

def wheel(pos):
    if pos < 85:
        return (255 - pos * 3, pos * 3, 0)
    if pos < 170:
        pos -= 85
        return (0, 255 - pos * 3, pos * 3)
    pos -= 170
    return (pos * 3, 0, 255 - pos * 3)

j = 0
while True:
    for i in range(12):
        np[i] = wheel((i * 21 + j) % 255)
    np.write()
    j = (j + 4) % 255
    utime.sleep_ms(20)
`,
    },
  },
  {
    id: "iot-mqtt",
    name: "IoT sensor → MQTT",
    thai: "ส่งค่าเซนเซอร์ขึ้น MQTT",
    description: "ESP32 publishes DHT22 readings over Wi-Fi/MQTT and listens for LED commands.",
    icon: "wifi",
    boards: WIFI_MCUS,
    parts: [
      { id: "D1", type: "dht22", label: "DHT1", dx: 26, dy: -16 },
      { id: "L1", type: "led", label: "LED1", dx: 50, dy: 12, props: { color: "blue" } },
    ],
    wiring: [
      ["D1.VCC", "@3v3"],
      ["D1.GND", "@gnd"],
      ["D1.DATA", "@digital:dht"],
      ["L1.A", "@digital:led"],
      ["L1.C", "@gnd"],
    ],
    code: {
      arduino: (p, b) => `#include <${b.family === "esp8266" ? "ESP8266WiFi.h" : "WiFi.h"}>
#include <PubSubClient.h>
#include <DHT.h>

const char* SSID = "Thosaphol-Sim";
const char* PASS = "simulated";
const char* BROKER = "broker.hivemq.com";

WiFiClient net;
PubSubClient mqtt(net);
DHT dht(${p.dht.ard}, DHT22);
const int LED = ${p.led.ard};

void onMessage(char* topic, byte* payload, unsigned int len) {
  String msg = "";
  for (int i = 0; i < len; i++) msg += (char)payload[i];
  Serial.print("cmd ");
  Serial.println(msg);
  digitalWrite(LED, msg == "on" ? HIGH : LOW);
}

void setup() {
  Serial.begin(115200);
  pinMode(LED, OUTPUT);
  dht.begin();
  WiFi.begin(SSID, PASS);
  while (WiFi.status() != WL_CONNECTED) {
    delay(250);
    Serial.print(".");
  }
  Serial.println(" Wi-Fi connected");
  mqtt.setServer(BROKER, 1883);
  mqtt.setCallback(onMessage);
  while (!mqtt.connect("tconnect-esp32")) delay(500);
  mqtt.subscribe("thosaphol/demo/led");
  Serial.println("MQTT connected");
}

void loop() {
  mqtt.loop();
  float t = dht.readTemperature();
  float h = dht.readHumidity();
  String json = "{\\"temp\\":" + String(t, 1) + ",\\"hum\\":" + String(h, 1) + "}";
  mqtt.publish("thosaphol/demo/dht", json.c_str());
  Serial.println(json);
  delay(2000);
}
`,
      micropython: (p) => `import network, utime, dht
from machine import Pin
from umqtt.simple import MQTTClient

wlan = network.WLAN(network.STA_IF)
wlan.active(True)
wlan.connect("Thosaphol-Sim", "simulated")
while not wlan.isconnected():
    utime.sleep_ms(250)
print("Wi-Fi", wlan.ifconfig()[0])

led = Pin(${p.led.gpio}, Pin.OUT)
sensor = dht.DHT22(Pin(${p.dht.gpio}))

def on_msg(topic, msg):
    print("cmd", msg)
    led.value(1 if msg == "on" else 0)

c = MQTTClient("tconnect-esp32", "broker.hivemq.com")
c.set_callback(on_msg)
c.connect()
c.subscribe("thosaphol/demo/led")

while True:
    sensor.measure()
    c.publish("thosaphol/demo/dht", '{"temp":%.1f,"hum":%.1f}' % (sensor.temperature(), sensor.humidity()))
    c.check_msg()
    utime.sleep(2)
`,
    },
  },

  {
    id: "legpod-hub",
    name: "LegPod gait hub (3 × MPU6050 + 4 × EMG)",
    thai: "วัดมุมเข่า/ข้อเท้าด้วย IMU 3 จุด + EMG 4 มัดกล้ามเนื้อ (ESP32-S3)",
    description:
      "Smart-rehab gait pod for one leg: THIGH MPU6050 on I²C bus 0 (GPIO5/6), SHANK (0x68) and FOOT (0x69) on bus 1 (GPIO1/2) through a 1 m cable, plus EMG envelopes of quadriceps, hamstrings, tibialis anterior and calf on ADC1 (GPIO9/8/7/4). 100 Hz complementary filter, 3 s standing calibration, CSV t_ms,thigh,shank,foot,knee,ankle,quad,ham,ta,gas. The walking leg stands for 4 s, then walks.",
    icon: "cpu",
    boards: ["esp32-s3-devkitc"],
    parts: [
      { id: "LEG", type: "gait-leg", label: "LEG", dx: -147, dy: 2 },
      { id: "THIGH", type: "mpu6050", label: "THIGH", dx: -26, dy: -34, props: { segment: "thigh", mount: "lateral", tilt: 4 } },
      { id: "SHANK", type: "mpu6050", label: "SHANK", dx: -40, dy: 34, rot: 180, props: { segment: "shank", mount: "front", tilt: -3 } },
      { id: "FOOT", type: "mpu6050", label: "FOOT", dx: -10, dy: 34, rot: 180, props: { segment: "foot", mount: "top", tilt: 6 } },
      { id: "QUAD", type: "emg", label: "QUAD", dx: -75, dy: -69, props: { muscle: "quad" } },
      { id: "HAM", type: "emg", label: "HAM", dx: -33, dy: -69, props: { muscle: "ham" } },
      { id: "TA", type: "emg", label: "TA", dx: 9, dy: -69, props: { muscle: "ta" } },
      { id: "GAS", type: "emg", label: "GAS", dx: 51, dy: -69, props: { muscle: "gas" } },
    ],
    wiring: [
      ["THIGH.VCC", "board.t1"],
      ["THIGH.GND", "board.t22"],
      ["THIGH.SDA", "board.t5"],
      ["THIGH.SCL", "board.t6"],
      ["SHANK.VCC", "board.t2"],
      ["SHANK.GND", "board.b1"],
      ["SHANK.SDA", "board.b4"],
      ["SHANK.SCL", "board.b5"],
      ["SHANK.AD0", "SHANK.GND"],
      ["FOOT.VCC", "SHANK.VCC"],
      ["FOOT.GND", "SHANK.GND"],
      ["FOOT.SDA", "SHANK.SDA"],
      ["FOOT.SCL", "SHANK.SCL"],
      ["FOOT.AD0", "FOOT.VCC"],
      ["QUAD.VCC", "board.t2"],
      ["QUAD.GND", "board.t22"],
      ["HAM.VCC", "QUAD.VCC"],
      ["HAM.GND", "QUAD.GND"],
      ["TA.VCC", "HAM.VCC"],
      ["TA.GND", "HAM.GND"],
      ["GAS.VCC", "TA.VCC"],
      ["GAS.GND", "TA.GND"],
      ["QUAD.ENV", "board.t15"],
      ["HAM.ENV", "board.t12"],
      ["TA.ENV", "board.t7"],
      ["GAS.ENV", "board.t4"],
    ],
    code: { arduino: () => LEGPOD_CODE },
  },

  // ------------------------------------------------------------------ PLC / industrial control
  {
    id: "pendulum-pid",
    name: "Inverted pendulum PID (stepper)",
    thai: "ลูกตุ้มกลับหัวบนราง คุมด้วย PID + สเต็ปเปอร์",
    description: "Arduino Mega balances a cart-pole: the pendulum angle (A0) and cart position (A1) feed a PID loop at 200 Hz that sets the speed of a NEMA 17 through an A4988 (1/16 step, AccelStepper). Hold the rig while running to push the pendulum.",
    icon: "cpu",
    boards: ["arduino-mega"],
    parts: [
      { id: "RIG", type: "pendulum-rig", label: "RIG", dx: 135, dy: -70 },
      { id: "DRV", type: "a4988", label: "DRV", dx: 120, dy: 50 },
      { id: "PSU", type: "psu24", label: "PSU", dx: 160, dy: 50 },
    ],
    wiring: [
      ["DRV.STEP", "board.d2"],
      ["DRV.DIR", "board.d3"],
      ["DRV.EN", "board.d4"],
      ["DRV.MS1", "board.5v"],
      ["DRV.MS2", "board.5v"],
      ["DRV.MS3", "board.5v"],
      ["DRV.RST", "DRV.SLP"],
      ["DRV.VDD", "board.5v"],
      ["DRV.GND", "board.gnd1"],
      ["DRV.VMOT", "PSU.VP"],
      ["DRV.PGND", "PSU.VN"],
      ["PSU.VN", "board.gnd2"],
      ["RIG.A+", "DRV.1A"],
      ["RIG.A-", "DRV.1B"],
      ["RIG.B+", "DRV.2A"],
      ["RIG.B-", "DRV.2B"],
      ["RIG.VCC", "board.5v"],
      ["RIG.GND", "board.gnd1"],
      ["RIG.ANG", "board.a0"],
      ["RIG.POS", "board.a1"],
      ["RIG.LIML", "board.d18"],
      ["RIG.LIMR", "board.d19"],
    ],
    code: { arduino: () => PENDULUM_CODE },
  },
  {
    id: "plc-start-stop",
    name: "PLC: motor start/stop (DOL)",
    thai: "PLC สตาร์ท/สต็อปมอเตอร์ 3 เฟส",
    description: "START / STOP pushbuttons into X0/X1, overload into X2, contactor K1 on Y0 with run and stop lamps. Classic seal-in ladder.",
    icon: "factory",
    boards: ["plc-fx16"],
    parts: [
      { id: "S1", type: "pb-no", label: "S1", dx: 38.1, dy: -40.64, props: { color: "green", legend: "START" } },
      { id: "S2", type: "pb-nc", label: "S2", dx: 66.04, dy: -40.64, props: { color: "red", legend: "STOP" } },
      { id: "H1", type: "pilot-lamp", label: "H1", dx: 38.1, dy: 109.22, props: { color: "green" } },
      { id: "H2", type: "pilot-lamp", label: "H2", dx: 66.04, dy: 109.22, props: { color: "red" } },
      { id: "SUP", type: "supply3", label: "SUPPLY", dx: 149.86, dy: -71.12 },
      { id: "Q1", type: "mcb3", label: "Q1", dx: 157.48, dy: -40.64 },
      { id: "K1", type: "contactor", label: "K1", dx: 149.86, dy: 22.86 },
      { id: "OL", type: "overload", label: "F1", dx: 149.86, dy: 109.22 },
      { id: "M1", type: "motor3", label: "M1", dx: 147.32, dy: 160.02 },
    ],
    wiring: [
      ["S1.3", "board.p24"],
      ["S1.4", "board.x0"],
      ["S2.1", "board.p24"],
      ["S2.2", "board.x1"],
      ["OL.95", "board.p24"],
      ["OL.96", "board.x2"],
      ["K1.A1", "board.y0"],
      ["K1.A2", "board.com"],
      ["H1.X1", "board.y1"],
      ["H1.X2", "board.p0v_b"],
      ["H2.X1", "board.y2"],
      ["H2.X2", "board.p0v_b"],
      ["Q1.L1", "SUP.L1"],
      ["Q1.L2", "SUP.L2"],
      ["Q1.L3", "SUP.L3"],
      ["K1.L1", "Q1.T1"],
      ["K1.L2", "Q1.T2"],
      ["K1.L3", "Q1.T3"],
      ["OL.L1", "K1.T1"],
      ["OL.L2", "K1.T2"],
      ["OL.L3", "K1.T3"],
      ["M1.U", "OL.T1"],
      ["M1.V", "OL.T2"],
      ["M1.W", "OL.T3"],
    ],
    code: { ladder: () => serialiseLadder(startStopProgram()) },
  },
  {
    id: "plc-fwd-rev",
    name: "PLC: forward / reverse",
    thai: "PLC กลับทางหมุนมอเตอร์ (อินเตอร์ล็อก)",
    description: "Two contactors swap L1 and L3 to reverse the motor. Ladder interlocks stop K1 and K2 pulling in together.",
    icon: "repeat",
    boards: ["plc-fx16"],
    parts: [
      { id: "S1", type: "pb-no", label: "S1", dx: 30.48, dy: -40.64, props: { color: "green", legend: "FWD" } },
      { id: "S2", type: "pb-no", label: "S2", dx: 55.88, dy: -40.64, props: { color: "blue", legend: "REV" } },
      { id: "S3", type: "pb-nc", label: "S3", dx: 81.28, dy: -40.64, props: { color: "red", legend: "STOP" } },
      { id: "H1", type: "pilot-lamp", label: "H1", dx: 38.1, dy: 109.22, props: { color: "green" } },
      { id: "H2", type: "pilot-lamp", label: "H2", dx: 66.04, dy: 109.22, props: { color: "amber" } },
      { id: "SUP", type: "supply3", label: "SUPPLY", dx: 167.64, dy: -71.12 },
      { id: "K1", type: "contactor", label: "K1", dx: 144.78, dy: 0 },
      { id: "K2", type: "contactor", label: "K2", dx: 198.12, dy: 0 },
      { id: "OL", type: "overload", label: "F1", dx: 170.18, dy: 99.06 },
      { id: "M1", type: "motor3", label: "M1", dx: 167.64, dy: 152.4 },
    ],
    wiring: [
      ["S1.3", "board.p24"],
      ["S1.4", "board.x0"],
      ["S2.3", "board.p24"],
      ["S2.4", "board.x1"],
      ["S3.1", "board.p24"],
      ["S3.2", "board.x2"],
      ["OL.95", "board.p24"],
      ["OL.96", "board.x3"],
      ["K1.A1", "board.y0"],
      ["K1.A2", "board.com"],
      ["K2.A1", "board.y1"],
      ["K2.A2", "board.com"],
      ["H1.X1", "board.y2"],
      ["H1.X2", "board.p0v_b"],
      ["H2.X1", "board.y3"],
      ["H2.X2", "board.p0v_b"],
      ["K1.L1", "SUP.L1"],
      ["K1.L2", "SUP.L2"],
      ["K1.L3", "SUP.L3"],
      ["K2.L1", "SUP.L1"],
      ["K2.L2", "SUP.L2"],
      ["K2.L3", "SUP.L3"],
      ["OL.L1", "K1.T1"],
      ["OL.L2", "K1.T2"],
      ["OL.L3", "K1.T3"],
      ["OL.L3", "K2.T1"],
      ["OL.L2", "K2.T2"],
      ["OL.L1", "K2.T3"],
      ["M1.U", "OL.T1"],
      ["M1.V", "OL.T2"],
      ["M1.W", "OL.T3"],
    ],
    code: { ladder: () => serialiseLadder(forwardReverseProgram()) },
  },
  {
    id: "plc-selector",
    name: "PLC: MAN-OFF-AUTO pump",
    thai: "PLC สวิตช์เลือก แมนนวล/ออโต้ + ไทม์เมอร์",
    description: "A 1-0-2 selector picks manual (hold RUN) or automatic (3 s on / 1 s off with TON timers). Lamps show the mode.",
    icon: "timer",
    boards: ["plc-fx16"],
    parts: [
      { id: "SA", type: "selector3", label: "SA1", dx: 38.1, dy: -45.72, props: { label1: "MAN", label0: "OFF", label2: "AUTO" } },
      { id: "S1", type: "pb-no", label: "S1", dx: 71.12, dy: -40.64, props: { color: "green", legend: "RUN" } },
      { id: "H1", type: "pilot-lamp", label: "H1", dx: 38.1, dy: 109.22, props: { color: "green" } },
      { id: "H2", type: "pilot-lamp", label: "H2", dx: 63.5, dy: 109.22, props: { color: "amber" } },
      { id: "H3", type: "pilot-lamp", label: "H3", dx: 88.9, dy: 109.22, props: { color: "white" } },
    ],
    wiring: [
      ["SA.13", "board.p24"],
      ["SA.14", "board.x0"],
      ["SA.23", "board.p24"],
      ["SA.24", "board.x1"],
      ["S1.3", "board.p24"],
      ["S1.4", "board.x2"],
      ["H1.X1", "board.y0"],
      ["H1.X2", "board.p0v_b"],
      ["H2.X1", "board.y1"],
      ["H2.X2", "board.p0v_b"],
      ["H3.X1", "board.y2"],
      ["H3.X2", "board.p0v_b"],
    ],
    code: { ladder: () => serialiseLadder(selectorTimerProgram()) },
  },
  {
    id: "plc-pneumatic",
    name: "PLC: air cylinder, 5/2 valve auto-cycle",
    thai: "PLC กระบอกลม + โซลินอยด์วาล์ว 5/2 วิ่งเข้า-ออกอัตโนมัติ",
    description: "START makes a double-acting cylinder extend and retract continuously between its reed switches a0/a1 (0.5 s dwell at the end); STOP sends it home and halts. 5/2 spring-return valve on Y0, stroke counter C0.",
    icon: "factory",
    boards: ["plc-fx16"],
    parts: [
      { id: "S1", type: "pb-no", label: "S1", dx: 38.1, dy: -40.64, props: { color: "green", legend: "START" } },
      { id: "S2", type: "pb-nc", label: "S2", dx: 66.04, dy: -40.64, props: { color: "red", legend: "STOP" } },
      { id: "H1", type: "pilot-lamp", label: "H1", dx: 38.1, dy: 109.22, props: { color: "green" } },
      { id: "CYL1", type: "cylinder", label: "CYL1", dx: 147.32, dy: -45.72 },
      { id: "YV1", type: "valve52", label: "YV1", dx: 152.4, dy: 12.7 },
      { id: "AIR", type: "air-supply", label: "AIR", dx: 160.02, dy: 63.5 },
    ],
    wiring: [
      ["S1.3", "board.p24"],
      ["S1.4", "board.x0"],
      ["S2.1", "board.p24"],
      ["S2.2", "board.x1"],
      ["CYL1.a0p", "board.p24"],
      ["CYL1.a0", "board.x2"],
      ["CYL1.a1p", "board.p24"],
      ["CYL1.a1", "board.x3"],
      ["YV1.A1", "board.y0"],
      ["YV1.A2", "board.com"],
      ["H1.X1", "board.y1"],
      ["H1.X2", "board.p0v_b"],
      ["AIR.P", "YV1.1"],
      ["YV1.4", "CYL1.A"],
      ["YV1.2", "CYL1.B"],
    ],
    code: { ladder: () => serialiseLadder(pneumaticCycleProgram()) },
  },
  {
    id: "plc-conveyor",
    name: "PLC: sorting conveyor, 3 stations",
    thai: "PLC สายพานคัดแยกกล่อง 3 สถานี + พร็อกซิมิตี้เซนเซอร์",
    description:
      "ST1 load: boxes arrive every 3 s (or click the belt), PE1 counts them. ST2 sort: at the pusher PE2 sees every box and the inductive PX1 only metal — metal boxes stop the belt and an air cylinder pushes them off. ST3 unload: PE3 at the end; when the bin is full the belt stops and the blue UNLOAD lamp lights: click the bin to empty it, then press START. START / STOP / E-STOP, run, stop, sort and unload lamps, counters C0–C2.",
    icon: "factory",
    boards: ["plc-fx16"],
    parts: [
      { id: "CONV", type: "conveyor", label: "CV1", dx: -180.32, dy: -150.08, props: { feed: 3, mix: "mixed" } },
      { id: "PE1", type: "prox-sensor", label: "PE1", dx: -140.58, dy: -107.47, rot: 180, props: { kind: "photo", legend: "ST1 LOAD" } },
      { id: "PX1", type: "prox-sensor", label: "PX1", dx: -46.04, dy: -107.47, rot: 180, props: { kind: "inductive", legend: "ST2 METAL" } },
      { id: "PE2", type: "prox-sensor", label: "PE2", dx: -34.58, dy: -107.47, rot: 180, props: { kind: "photo", legend: "ST2 PUSHER" } },
      { id: "PE3", type: "prox-sensor", label: "PE3", dx: 34.42, dy: -107.47, rot: 180, props: { kind: "photo", legend: "ST3 END" } },
      { id: "CYL1", type: "cylinder", label: "CYL1", dx: -81.95, dy: -184.51, rot: 90, props: { stroke: 100, speed: 250 } },
      { id: "BIN", type: "bin", label: "BIN", dx: 73.68, dy: -150.84, props: { capacity: 5 } },
      { id: "S1", type: "pb-no", label: "S1", dx: -190.32, dy: -42.78, props: { color: "green", legend: "START" } },
      { id: "S2", type: "pb-nc", label: "S2", dx: -164.32, dy: -42.78, props: { color: "red", legend: "STOP" } },
      { id: "ES", type: "estop", label: "ES1", dx: -177.32, dy: -5.24 },
      { id: "H1", type: "pilot-lamp", label: "H1", dx: -110.32, dy: 69.22, props: { color: "green" } },
      { id: "H2", type: "pilot-lamp", label: "H2", dx: -84.32, dy: 69.22, props: { color: "red" } },
      { id: "H3", type: "pilot-lamp", label: "H3", dx: -58.32, dy: 69.22, props: { color: "amber" } },
      { id: "H4", type: "pilot-lamp", label: "H4", dx: -32.32, dy: 69.22, props: { color: "blue" } },
      { id: "YV1", type: "valve52", label: "YV1", dx: 11.68, dy: -21.51 },
      { id: "AIR", type: "air-supply", label: "AIR", dx: 19.68, dy: 32.38 },
    ],
    wiring: [
      ["S1.3", "board.p24"],
      ["S1.4", "board.x0"],
      ["S2.1", "board.p24"],
      ["S2.2", "board.x1"],
      ["ES.1", "board.p24"],
      ["ES.2", "board.x2"],
      ["PE1.BN", "board.p24"],
      ["PE1.BU", "board.p0v"],
      ["PE1.BK", "board.x3"],
      ["PX1.BN", "PE1.BN"],
      ["PX1.BU", "PE1.BU"],
      ["PX1.BK", "board.x4"],
      ["PE2.BN", "PX1.BN"],
      ["PE2.BU", "PX1.BU"],
      ["PE2.BK", "board.x5"],
      ["CYL1.a0p", "board.p24"],
      ["CYL1.a0", "board.x6"],
      ["PE3.BN", "PE1.BN"],
      ["PE3.BU", "PE1.BU"],
      ["PE3.BK", "board.x7"],
      ["CONV.M+", "board.y0"],
      ["CONV.M-", "board.com"],
      ["YV1.A1", "board.y1"],
      ["YV1.A2", "board.com"],
      ["H1.X1", "board.y2"],
      ["H1.X2", "board.p0v_b"],
      ["H2.X1", "board.y3"],
      ["H2.X2", "board.p0v_b"],
      ["H3.X1", "board.y4"],
      ["H3.X2", "board.p0v_b"],
      ["H4.X1", "board.y5"],
      ["H4.X2", "board.p0v_b"],
      ["AIR.P", "YV1.1"],
      ["YV1.4", "CYL1.A"],
      ["YV1.2", "CYL1.B"],
    ],
    code: { ladder: () => serialiseLadder(conveyorSortProgram()) },
  },
  {
    id: "plc-springroll",
    name: "PLC: spring-roll factory (3 lines, 2 robots)",
    thai: "โรงงานปอเปี๊ยะจำลอง: หยอดแป้ง อบแผ่น ใส่ไส้ ม้วน แพ็กลงกล่อง",
    description:
      "32-point PLC runs a spring-roll line. Line A: the dispenser drops batter every 2.5 s, the oven bakes it into sheets, the QC camera spots torn sheets and the pusher sends them down the reject belt to the waste bin, robot R1 adds filling, the roller rolls it, and rolls wait at the end. Robot R2 packs them 6 to a carton on line B, which carries full cartons to shipping. START / STOP / E-STOP, lamps, counters; click the hopper to refill, the bins to empty them, the robots to run a cycle by hand.",
    icon: "factory",
    boards: ["plc-fx32"],
    parts: [
      { id: "LINEA", type: "conveyor-long", label: "CV1", dx: -360.32, dy: -220.08, props: {"end": "stop", "mix": "none", "feed": 0} },
      { id: "D1", type: "batter-dispenser", label: "D1", dx: -342.31, dy: -221.93 },
      { id: "OV1", type: "oven", label: "OV1", dx: -303.61, dy: -221.93 },
      { id: "CYL1", type: "cylinder", label: "CYL1", dx: -219.33, dy: -255.63, rot: 90, props: {"stroke": 100, "speed": 300} },
      { id: "VS1", type: "prox-sensor", label: "VS1", dx: -162.96, dy: -264.44, props: {"kind": "vision", "legend": "QC CAMERA"} },
      { id: "LINER", type: "conveyor-short", label: "CV3", dx: -296.32, dy: -168.08, props: {"dir": "left", "mix": "none"} },
      { id: "WASTE", type: "bin", label: "WASTE", dx: -312.32, dy: -168.59, props: {"capacity": 20, "legend": "WASTE"} },
      { id: "PE1", type: "prox-sensor", label: "PE1", dx: -96.96, dy: -178.62, rot: 180, props: {"kind": "photo", "legend": "AT FILL"} },
      { id: "R1", type: "robot-arm", label: "R1", dx: -113.85, dy: -290.48, props: {"task": "fill", "pickX": -38.0, "pickY": -12.0, "placeX": 1.4, "placeY": 70.7} },
      { id: "RL1", type: "roller", label: "RL1", dx: -33.77, dy: -221.93 },
      { id: "PE2", type: "prox-sensor", label: "PE2", dx: -21.96, dy: -178.62, rot: 180, props: {"kind": "photo", "legend": "AT ROLLER"} },
      { id: "PE3", type: "prox-sensor", label: "PE3", dx: 79.54, dy: -264.44, props: {"kind": "photo", "legend": "ROLL READY"} },
      { id: "LINEB", type: "conveyor", label: "CV2", dx: -83.32, dy: -95.08, props: {"mix": "carton", "feed": 1, "gap": 60, "cap": 6} },
      { id: "R2", type: "robot-arm", label: "R2", dx: 70.65, dy: -160.48, props: {"task": "pick", "pickX": 0.5, "pickY": -61.4, "placeX": 32.8, "placeY": 63.1} },
      { id: "PE4", type: "prox-sensor", label: "PE4", dx: 119.9, dy: -54.16, rot: 180, props: {"kind": "photo", "legend": "CARTON IN"} },
      { id: "PE5", type: "prox-sensor", label: "PE5", dx: 134.9, dy: -54.16, rot: 180, props: {"kind": "photo", "legend": "CARTON OUT"} },
      { id: "SHIP", type: "bin", label: "SHIP", dx: 170.25, dy: -97.47, props: {"capacity": 12, "legend": "SHIPPING"} },
      { id: "S1", type: "pb-no", label: "S1", dx: -260.32, dy: -22.78, props: {"color": "green", "legend": "START"} },
      { id: "S2", type: "pb-nc", label: "S2", dx: -234.32, dy: -22.78, props: {"color": "red", "legend": "STOP"} },
      { id: "ES", type: "estop", label: "ES1", dx: -247.32, dy: 11.76 },
      { id: "H1", type: "pilot-lamp", label: "H1", dx: -160.32, dy: 72.22, props: {"color": "green"} },
      { id: "H2", type: "pilot-lamp", label: "H2", dx: -134.32, dy: 72.22, props: {"color": "red"} },
      { id: "H3", type: "pilot-lamp", label: "H3", dx: -108.32, dy: 72.22, props: {"color": "amber"} },
      { id: "YV1", type: "valve52", label: "YV1", dx: -290.32, dy: -293.51 },
      { id: "AIR", type: "air-supply", label: "AIR", dx: -350.32, dy: -302.62 },
    ],
    wiring: [
      ["S1.3", "board.p24"],
      ["S1.4", "board.x0"],
      ["S2.1", "board.p24"],
      ["S2.2", "board.x1"],
      ["ES.1", "board.p24"],
      ["ES.2", "board.x2"],
      ["LINEA.M+", "board.y0"],
      ["LINEA.M-", "board.com"],
      ["LINEB.M+", "board.y1"],
      ["LINEB.M-", "board.com"],
      ["LINER.M+", "board.y2"],
      ["LINER.M-", "board.com"],
      ["D1.A1", "board.y3"],
      ["D1.A2", "board.com"],
      ["D1.Lp", "board.p24"],
      ["D1.Lm", "board.p0v"],
      ["D1.LOW", "board.x3"],
      ["OV1.H1", "board.y4"],
      ["OV1.H2", "board.com"],
      ["OV1.Tp", "board.p24"],
      ["OV1.Tm", "board.p0v"],
      ["OV1.RDY", "board.x4"],
      ["VS1.BN", "board.p24"],
      ["VS1.BU", "board.p0v"],
      ["VS1.BK", "board.x5"],
      ["CYL1.a0p", "board.p24"],
      ["CYL1.a0", "board.x6"],
      ["YV1.A1", "board.y5"],
      ["YV1.A2", "board.com"],
      ["AIR.P", "YV1.1"],
      ["YV1.4", "CYL1.A"],
      ["YV1.2", "CYL1.B"],
      ["PE1.BN", "board.p24"],
      ["PE1.BU", "board.p0v"],
      ["PE1.BK", "board.x7"],
      ["R1.Vp", "board.p24"],
      ["R1.Vm", "board.p0v"],
      ["R1.START", "board.y6"],
      ["R1.READY", "board.x10"],
      ["RL1.R1", "board.y7"],
      ["RL1.R2", "board.com"],
      ["PE2.BN", "PE1.BN"],
      ["PE2.BU", "PE1.BU"],
      ["PE2.BK", "board.x11"],
      ["PE3.BN", "VS1.BN"],
      ["PE3.BU", "VS1.BU"],
      ["PE3.BK", "board.x12"],
      ["R2.Vp", "board.p24"],
      ["R2.Vm", "board.p0v"],
      ["R2.START", "board.y10"],
      ["R2.READY", "board.x13"],
      ["PE4.BN", "board.p24"],
      ["PE4.BU", "board.p0v"],
      ["PE4.BK", "board.x14"],
      ["PE5.BN", "PE4.BN"],
      ["PE5.BU", "PE4.BU"],
      ["PE5.BK", "board.x15"],
      ["H1.X1", "board.y11"],
      ["H1.X2", "board.p0v_b"],
      ["H2.X1", "board.y12"],
      ["H2.X2", "board.p0v_b"],
      ["H3.X1", "board.y13"],
      ["H3.X2", "board.p0v_b"],
    ],
    code: { ladder: () => serialiseLadder(springRollProgram()) },
  },
  {
    id: "relay-start-stop",
    name: "Hard-wired start/stop (no PLC)",
    thai: "วงจรควบคุมมอเตอร์ด้วยรีเลย์ (ไม่ใช้ PLC)",
    description: "Pure relay logic on a 24 V supply: STOP (NC) → START (NO) with K1's 13-14 aux contact as the seal-in, overload 95-96 in series, run/stop lamps on K1's contacts.",
    icon: "zap",
    boards: ["plc-fx16"],
    parts: [
      { id: "PSU", type: "psu24", label: "G1", dx: -63.5, dy: -10.16 },
      { id: "S2", type: "pb-nc", label: "S2", dx: 30.48, dy: -40.64, props: { color: "red", legend: "STOP" } },
      { id: "S1", type: "pb-no", label: "S1", dx: 58.42, dy: -40.64, props: { color: "green", legend: "START" } },
      { id: "H1", type: "pilot-lamp", label: "H1", dx: 30.48, dy: 109.22, props: { color: "green" } },
      { id: "H2", type: "pilot-lamp", label: "H2", dx: 58.42, dy: 109.22, props: { color: "red" } },
      { id: "SUP", type: "supply3", label: "SUPPLY", dx: 149.86, dy: -71.12 },
      { id: "K1", type: "contactor", label: "K1", dx: 149.86, dy: 0 },
      { id: "OL", type: "overload", label: "F1", dx: 149.86, dy: 91.44 },
      { id: "M1", type: "motor3", label: "M1", dx: 147.32, dy: 144.78 },
    ],
    wiring: [
      ["OL.95", "PSU.VP"],
      ["S2.1", "OL.96"],
      ["S1.3", "S2.2"],
      ["K1.A1", "S1.4"],
      ["K1.13", "S2.2"],
      ["K1.14", "K1.A1"],
      ["K1.A2", "PSU.VN"],
      ["H1.X1", "K1.A1"],
      ["H1.X2", "PSU.VN"],
      ["K1.21", "PSU.VP"],
      ["H2.X1", "K1.22"],
      ["H2.X2", "PSU.VN"],
      ["K1.L1", "SUP.L1"],
      ["K1.L2", "SUP.L2"],
      ["K1.L3", "SUP.L3"],
      ["OL.L1", "K1.T1"],
      ["OL.L2", "K1.T2"],
      ["OL.L3", "K1.T3"],
      ["M1.U", "OL.T1"],
      ["M1.V", "OL.T2"],
      ["M1.W", "OL.T3"],
    ],
    code: {
      ladder: () =>
        serialiseLadder({
          kind: "ladder",
          symbols: {},
          rungs: [rung([{ cells: [] }], [], "This circuit is hard-wired relay logic — it works with no PLC program. Press START / STOP on the canvas while the simulation runs.")],
        }),
    },
  },
];

export function templateFor(id: string) {
  return TEMPLATES.find((t) => t.id === id);
}

export function templateSupports(t: Template, boardId: string) {
  if (t.boards && !t.boards.includes(boardId)) return false;
  const b = getBoard(boardId);
  return b.languages.some((l) => t.code[l]);
}

export const BOARD_ORIGIN = { x: 20.32, y: 30.48 };

export function instantiateTemplate(t: Template, boardId: string, langPref?: Lang): Pick<Project, "parts" | "wires" | "lang" | "code" | "scenario"> & { log: string[] } {
  const board = getBoard(boardId);
  const log: string[] = [];
  const boardInst: PartInstance = { id: BOARD_ID, type: `board:${board.id}`, label: board.short, x: BOARD_ORIGIN.x, y: BOARD_ORIGIN.y, rot: 0, props: {} };
  const parts: PartInstance[] = [boardInst];
  const right = BOARD_ORIGIN.x + board.width;
  const midY = BOARD_ORIGIN.y + board.height / 2;
  for (const p of t.parts) {
    const def = getPart(p.type)!;
    parts.push({
      id: p.id,
      type: p.type,
      label: p.label,
      x: Math.round((right + p.dx) / 2.54) * 2.54 - 1.27,
      y: Math.round((midY + p.dy - def.h / 2) / 2.54) * 2.54 - 1.27,
      rot: p.rot ?? 0,
      props: { ...Object.fromEntries(def.props.map((s) => [s.key, s.default])), ...(p.props ?? {}) },
    });
  }
  const wires: Wire[] = [];
  const pins: Record<string, PinRef> = {};
  const reserved = new Set<string>();
  let colorIdx = 0;
  const toRef = (bp: BoardPin): PinRef => ({
    id: bp.id,
    gpio: bp.gpio ?? -1,
    label: bp.label,
    ard: board.family === "avr" && bp.label.startsWith("A") ? bp.label : String(bp.gpio),
  });
  const project = { parts, wires };
  // resolve explicit board-pin tokens first so later choices stay distinct
  const ordered = [...t.wiring].sort((a, b) => (a[1].startsWith("@adc") ? -1 : 0) - (b[1].startsWith("@adc") ? -1 : 0));
  for (const [ep, token] of ordered) {
    const [pid, pinId] = ep.split(".");
    const inst = parts.find((x) => x.id === pid);
    const def = inst && getPart(inst.type);
    const pin = def?.pins.find((x) => x.id === pinId);
    if (!inst || !pin) continue;
    const at = endpointPos(parts, inst.id, pin.id);
    let target: BoardPin | undefined;
    if (!token.startsWith("@")) {
      const [p2, pin2] = token.split(".");
      // control panels: +24 V red, 0 V / COM dark, compressed air blue, everything else from the palette
      const color =
        pin.role === "air" || pinRoleOf(parts, p2, pin2) === "air"
          ? WIRE_COLORS.air
          : p2 === "board" && /^p24$/.test(pin2)
            ? WIRE_COLORS.vcc
            : p2 === "board" && /^(com|p0v.*)$/.test(pin2)
              ? WIRE_COLORS.gnd
              : WIRE_COLORS.signal[colorIdx++ % WIRE_COLORS.signal.length];
      wires.push({ id: newId("w"), from: { part: p2, pin: pin2 }, to: { part: pid, pin: pinId }, color, points: [] });
      continue;
    }
    const tk = token.slice(1);
    if (tk === "gnd") target = chooseGnd(board, at, parts);
    else if (tk === "5v") target = choosePowerPin(board, true, at, parts);
    else if (tk === "3v3") target = choosePowerPin(board, false, at, parts);
    else if (tk === "logic") target = choosePowerPin(board, board.logicV >= 5, at, parts);
    else if (tk === "sda" || tk === "scl") target = choosePin(board, project, tk as Cap, pin.role, at, reserved);
    else {
      const m = tk.match(/^(\w+)(\?)?:(\w+)$/);
      if (!m) continue;
      const [, cap, optional, name] = m;
      target = choosePin(board, project, cap as Cap, pin.role, at, reserved);
      if (!target) {
        if (!optional) log.push(`${board.short} has no free ${cap.toUpperCase()} pin for ${inst.label}.${pin.label}`);
        continue;
      }
      pins[name] = toRef(target);
    }
    if (!target) continue;
    reserved.add(target.id);
    if ((inst.type === "led" || inst.type === "rgb-led") && pin.role === "anode" && target.kind === "gpio") {
      // every LED gets a current-limiting resistor
      const rid = `R_${inst.id}_${pin.id}`;
      const count = parts.filter((x) => x.type === "resistor").length;
      parts.push({ id: rid, type: "resistor", label: `R${count + 1}`, x: Math.round((inst.x - 4) / 2.54) * 2.54 - 1.27, y: Math.round((inst.y + 18 + (count % 3) * 4) / 2.54) * 2.54 - 1.27, rot: 0, props: { ohms: board.logicV >= 5 ? 220 : 100 } });
      const c = WIRE_COLORS.signal[colorIdx++ % WIRE_COLORS.signal.length];
      wires.push({ id: newId("w"), from: { part: BOARD_ID, pin: target.id }, to: { part: rid, pin: "1" }, color: c, points: [] });
      wires.push({ id: newId("w"), from: { part: rid, pin: "2" }, to: { part: pid, pin: pinId }, color: c, points: [] });
      continue;
    }
    const color = pin.role === "vcc" ? WIRE_COLORS.vcc : pin.role === "gnd" || pin.role === "cathode" ? WIRE_COLORS.gnd : WIRE_COLORS.signal[colorIdx++ % WIRE_COLORS.signal.length];
    wires.push({ id: newId("w"), from: { part: BOARD_ID, pin: target.id }, to: { part: pid, pin: pinId }, color, points: [] });
  }
  const lang: Lang = langPref && board.languages.includes(langPref) && t.code[langPref] ? langPref : board.languages.find((l) => t.code[l]) ?? board.defaultLang;
  const code: Partial<Record<Lang, string>> = {};
  for (const l of board.languages) {
    const gen = t.code[l];
    if (gen) {
      try {
        code[l] = gen(pins, board);
      } catch {
        code[l] = `// This template needs pins that ${board.short} cannot provide.`;
      }
    }
  }
  const scenario = defaultScenarioState(t.scenario ?? "lab");
  if (t.scenarioParams) scenario.params = { ...scenario.params, ...t.scenarioParams };
  return { parts, wires, lang, code, scenario, log };
}

const PENDULUM_CODE = `// Inverted pendulum on a rail — PID balancing with an A4988 + NEMA 17 (Arduino Mega)
#include <AccelStepper.h>

const int STEP_PIN = 2;
const int DIR_PIN = 3;
const int EN_PIN = 4;          // A4988 EN is active-LOW
const int ANGLE_PIN = A0;      // pendulum angle: 1/2 VCC = upright, + = leaning right
const int CART_PIN = A1;       // cart position: 1/2 VCC = centre of the rail
const int LIMIT_L = 18;        // LOW at the left end of the rail
const int LIMIT_R = 19;        // LOW at the right end

// mechanics: 200 steps/rev x 1/16 microstep (MS1-MS3 high), GT2 belt = 40 mm per rev
const float STEPS_PER_M = 200.0 * 16 / 0.040;   // 80 000 steps per metre
const float RAIL_M = 0.6;

// PID on the pendulum angle; the output is the cart acceleration (m/s^2 per rad)
float Kp = 50.0;
float Ki = 0.5;
float Kd = 6.0;
// outer loop that keeps the cart near the middle of the rail
float Kx = 5.0;
float Kv = 6.0;

AccelStepper stepper(AccelStepper::DRIVER, STEP_PIN, DIR_PIN);

float integral = 0;
float lastErr = 0;
float cartSpeed = 0;           // commanded cart speed (m/s)
unsigned long lastUs = 0;
bool balancing = true;
int tick = 0;

float angleRad() {
  return (analogRead(ANGLE_PIN) / 1023.0 - 0.5) * 2 * PI;
}

float cartM() {
  return (analogRead(CART_PIN) / 1023.0 - 0.5) * RAIL_M;
}

void setup() {
  Serial.begin(115200);
  pinMode(EN_PIN, OUTPUT);
  digitalWrite(EN_PIN, LOW);            // enable the driver
  pinMode(LIMIT_L, INPUT_PULLUP);
  pinMode(LIMIT_R, INPUT_PULLUP);
  stepper.setMaxSpeed(2.0 * STEPS_PER_M);
  lastErr = angleRad();
  lastUs = micros();
  Serial.println("Inverted pendulum: PID balancing");
}

void loop() {
  unsigned long now = micros();
  if (now - lastUs >= 5000) {           // 200 Hz control loop
    float dt = (now - lastUs) / 1000000.0;
    lastUs = now;
    float theta = angleRad();
    float x = cartM();
    if (balancing && fabs(theta) < 0.6) {
      float err = theta;                // setpoint: upright (0 rad)
      integral = constrain(integral + err * dt, -0.2, 0.2);
      float deriv = (err - lastErr) / dt;
      float accel = Kp * err + Ki * integral + Kd * deriv   // move the cart under the pendulum
                  + Kx * x + Kv * cartSpeed;                // and drift back to the centre
      cartSpeed = constrain(cartSpeed + accel * dt, -1.5, 1.5);
    } else {
      balancing = false;                // it fell over: stop the cart
      cartSpeed = 0;
    }
    lastErr = theta;
    if (digitalRead(LIMIT_L) == LOW && cartSpeed < 0) cartSpeed = 0;
    if (digitalRead(LIMIT_R) == LOW && cartSpeed > 0) cartSpeed = 0;
    stepper.setSpeed(cartSpeed * STEPS_PER_M);
    tick++;
    if (tick % 10 == 0) {               // 20 Hz telemetry for the plotter
      Serial.print("angle:");
      Serial.print(theta * 57.2958, 2);
      Serial.print(",cart_mm:");
      Serial.print(x * 1000, 1);
      Serial.print(",speed:");
      Serial.println(cartSpeed, 3);
    }
  }
  stepper.runSpeed();
}
`;

const LEGPOD_CODE = `// LegPod Hub - gait angles from 3 x MPU6050 and muscle activity from 4 x EMG on one leg
// Smart Rehabilitation Station
//
// Board: XIAO ESP32-S3. Simulated on an ESP32-S3-DevKitC: same chip, same GPIO numbers,
// so this sketch runs unchanged on the XIAO.
//   I2C bus 0 (Wire) : SDA GPIO5 (XIAO D4), SCL GPIO6 (XIAO D5) -> THIGH MPU 0x68
//   I2C bus 1 (Wire1): SDA GPIO1 (XIAO D0), SCL GPIO2 (XIAO D1) -> SHANK MPU 0x68 (AD0 = GND)
//                                                               -> FOOT  MPU 0x69 (AD0 = 3V3)
//   EMG envelopes (MyoWare 2.0 type, ENV output) on ADC1:
//     quadriceps GPIO9 (XIAO D10), hamstrings GPIO8 (D9), tibialis anterior GPIO7 (D8), calf GPIO4 (D3)
// Serial 115200, CSV: t_ms,thigh,shank,foot,knee,ankle,quad,ham,ta,gas
//   angles in degrees; segment angle + when its lower end swings forward (foot: toes up)
//   knee  = thigh - shank   (flexion +)
//   ankle = shank - foot    (plantarflexion +, dorsiflexion -)
//   quad,ham,ta,gas = EMG envelope above the resting level, in mV
// Stand still and relaxed for the first 3 s: every pod's gyro bias and standing angle,
// and every muscle's resting EMG level are calibrated.

#include <Wire.h>

const int SDA0 = 5;   // XIAO D4
const int SCL0 = 6;   // XIAO D5
const int SDA1 = 1;   // XIAO D0
const int SCL1 = 2;   // XIAO D1

const float ALPHA = 0.99;               // complementary filter: weight of the gyro
const float GATE_G = 0.05;              // use gravity only while |a| is within 0.05 g of 1 g
const unsigned long PERIOD_US = 10000;  // 100 Hz
const unsigned long CAL_MS = 3000;      // stand still this long after power-up

// How a pod is mounted decides which axes give its sagittal angle
// (Y along the limb toward the hip = the arrow on the lid, Z out of the skin):
//   LATERAL  side of the limb, Z sideways : angle = atan2(ax, ay),  rate = +gz
//   FRONT    front of the shin, Z forward : angle = atan2(az, ay),  rate = -gx
//   TOP      top of the foot, Z up        : angle = atan2(-ay, az), rate = -gx
const int LATERAL = 0;
const int FRONT = 1;
const int TOP = 2;
const int SIDE = 1;                     // right leg 1, left leg -1 (mirrors a LATERAL pod)

const int N = 3;
String NAME[3] = {"THIGH", "SHANK", "FOOT"};
const int BUS[3] = {0, 1, 1};
const int ADDR[3] = {0x68, 0x68, 0x69};
const int MOUNT[3] = {LATERAL, FRONT, TOP};

// EMG: quadriceps, hamstrings, tibialis anterior, calf (gastrocnemius)
const int M = 4;
const int EMG_PIN[4] = {9, 8, 7, 4};    // XIAO D10, D9, D8, D3 (all ADC1, usable with Wi-Fi on)
String EMG_NAME[4] = {"quad", "ham", "ta", "gas"};
float emgRest[4];                       // resting envelope (mV) from calibration
float emg[4];                           // envelope above rest (mV)

const float ACC_LSB = 4096.0;           // +-8 g  (heel strike can exceed 2 g)
const float GYR_LSB = 32.8;             // +-1000 deg/s

float ax, ay, az, gx, gy, gz;           // last reading of the pod being read (g, deg/s)
float angle[3];                         // filtered segment angles (deg)
float offset[3];                        // standing angle from calibration
float bias[3];                          // gyro bias (deg/s)
bool ok[3];
unsigned long nextUs;
unsigned long lastUs;

void writeReg(TwoWire &bus, int addr, int reg, int val) {
  bus.beginTransmission(addr);
  bus.write(reg);
  bus.write(val);
  bus.endTransmission();
}

bool initMpu(TwoWire &bus, int addr) {
  bus.beginTransmission(addr);
  if (bus.endTransmission() != 0) return false;  // nobody answered
  writeReg(bus, addr, 0x6B, 0x01);  // PWR_MGMT_1: wake up, PLL clock
  writeReg(bus, addr, 0x1A, 0x03);  // CONFIG: low-pass ~44 Hz
  writeReg(bus, addr, 0x1B, 0x10);  // GYRO_CONFIG: +-1000 deg/s
  writeReg(bus, addr, 0x1C, 0x10);  // ACCEL_CONFIG: +-8 g
  return true;
}

bool readRaw(TwoWire &bus, int addr) {
  bus.beginTransmission(addr);
  bus.write(0x3B);                  // ACCEL_XOUT_H
  if (bus.endTransmission(false) != 0) return false;
  if (bus.requestFrom(addr, 14) != 14) return false;
  int16_t r[7];
  for (int k = 0; k < 7; k++) {
    int hi = bus.read();
    int lo = bus.read();
    r[k] = (int16_t)((hi << 8) | lo);
  }
  ax = r[0] / ACC_LSB;
  ay = r[1] / ACC_LSB;
  az = r[2] / ACC_LSB;
  gx = r[4] / GYR_LSB;              // r[3] is the die temperature
  gy = r[5] / GYR_LSB;
  gz = r[6] / GYR_LSB;
  return true;
}

bool readImu(int i) {
  if (BUS[i] == 0) return readRaw(Wire, ADDR[i]);
  return readRaw(Wire1, ADDR[i]);
}

float accAngle(int i) {
  if (MOUNT[i] == FRONT) return atan2(az, ay) * RAD_TO_DEG;
  if (MOUNT[i] == TOP) return atan2(-ay, az) * RAD_TO_DEG;
  return atan2(SIDE * ax, ay) * RAD_TO_DEG;
}

float gyroRate(int i) {
  if (MOUNT[i] == LATERAL) return SIDE * gz;
  return -gx;
}

void calibrate() {
  Serial.println("# calibrating - stand still for 3 s");
  float sumA[3] = {0, 0, 0};
  float sumG[3] = {0, 0, 0};
  int n[3] = {0, 0, 0};
  float sumE[4] = {0, 0, 0, 0};
  int nE = 0;
  unsigned long start = millis();
  while (millis() - start < CAL_MS) {
    for (int i = 0; i < N; i++) {
      if (ok[i] && readImu(i)) {
        sumA[i] += accAngle(i);
        sumG[i] += gyroRate(i);
        n[i]++;
      }
    }
    for (int k = 0; k < M; k++) sumE[k] += analogReadMilliVolts(EMG_PIN[k]);
    nE++;
    delay(10);
  }
  for (int k = 0; k < M; k++) {
    emgRest[k] = sumE[k] / nE;
    emg[k] = 0;
  }
  Serial.print("# EMG rest (mV):");
  for (int k = 0; k < M; k++) {
    Serial.print(" ");
    Serial.print(EMG_NAME[k]);
    Serial.print(" ");
    Serial.print(emgRest[k], 0);
  }
  Serial.println();
  for (int i = 0; i < N; i++) {
    offset[i] = n[i] > 0 ? sumA[i] / n[i] : 0;
    bias[i] = n[i] > 0 ? sumG[i] / n[i] : 0;
    angle[i] = 0;
    Serial.print("# ");
    Serial.print(NAME[i]);
    Serial.print(" standing angle ");
    Serial.print(offset[i], 2);
    Serial.print(" deg, gyro bias ");
    Serial.print(bias[i], 2);
    Serial.println(" deg/s");
  }
}

void setup() {
  Serial.begin(115200);
  Wire.begin(SDA0, SCL0, 400000);   // short bus inside the hub
  Wire1.begin(SDA1, SCL1, 100000);  // ~1 m cable to the shank and foot pods: start at 100 kHz
  for (int i = 0; i < N; i++) {
    if (BUS[i] == 0) ok[i] = initMpu(Wire, ADDR[i]);
    else ok[i] = initMpu(Wire1, ADDR[i]);
    Serial.print("# ");
    Serial.print(NAME[i]);
    Serial.print(ok[i] ? " found at 0x" : " NOT FOUND at 0x");
    Serial.println(ADDR[i], HEX);
  }
  calibrate();
  Serial.println("t_ms,thigh,shank,foot,knee,ankle,quad,ham,ta,gas");
  lastUs = micros();
  nextUs = lastUs + PERIOD_US;
}

void loop() {
  unsigned long now = micros();
  if ((long)(now - nextUs) < 0) return;  // wait for the next 10 ms tick
  nextUs += PERIOD_US;
  float dt = (now - lastUs) / 1000000.0;
  lastUs = now;

  for (int i = 0; i < N; i++) {
    if (!ok[i] || !readImu(i)) continue;
    float a = accAngle(i) - offset[i];   // from gravity: wrong while the leg accelerates
    float w = gyroRate(i) - bias[i];     // from the gyro: smooth but drifts
    // complementary filter; the gravity correction is skipped during swing and heel strike,
    // when the pod's own acceleration makes |a| differ from 1 g
    float norm = sqrt(ax * ax + ay * ay + az * az);
    float k = fabs(norm - 1.0) < GATE_G ? 1 - ALPHA : 0;
    angle[i] = (1 - k) * (angle[i] + w * dt) + k * a;
  }
  float knee = angle[0] - angle[1];
  float ankle = angle[1] - angle[2];

  // EMG: the sensor already smooths the envelope; subtract the resting level, light extra smoothing
  for (int k = 0; k < M; k++) {
    float mv = analogReadMilliVolts(EMG_PIN[k]) - emgRest[k];
    if (mv < 0) mv = 0;
    emg[k] = 0.6 * emg[k] + 0.4 * mv;
  }

  Serial.print(millis());
  Serial.print(',');
  Serial.print(angle[0], 1);
  Serial.print(',');
  Serial.print(angle[1], 1);
  Serial.print(',');
  Serial.print(angle[2], 1);
  Serial.print(',');
  Serial.print(knee, 1);
  Serial.print(',');
  Serial.print(ankle, 1);
  for (int k = 0; k < M; k++) {
    Serial.print(',');
    Serial.print((int)emg[k]);
  }
  Serial.println();
}
`;

#include <WiFi.h>
#include <Wire.h>
#include <Adafruit_BMP280.h>
#include <Adafruit_BMP085.h>

#include "secrets.h"
#include "roots.h"
#define HEATER_API_URL "https://development-of-a-heating-system-usi.vercel.app/api/data"

#ifndef WIFI_SSID
#define WIFI_SSID "YOUR_WIFI_NAME"
#define WIFI_PASSWORD "YOUR_WIFI_PASSWORD"
#endif

#ifdef HEATER_API_URL
#include "ArduinoJson.h"
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <time.h>
#endif

// ===== TB6612FNG motor driver pins =====
#define PWMB       23
#define BIN2       25
#define BIN1       33
#define MOTOR_CH   0
#define MOTOR_FREQ 1000
#define MOTOR_RES  8  // PWM duty: 0-255

// ===== Solar irradiance sensor (uncalibrated) =====
const int SOLAR_PIN = 34;
const float SOLAR_SHUNT_OHM = 4.7f;
const int SOLAR_ADC_SAMPLES = 100;
struct SolarReading {
  float raw;
  float mv;
  bool valid;
};
SolarReading readSolar() {
  float rawSum = 0, mvSum = 0;
  for (int i = 0; i < SOLAR_ADC_SAMPLES; i++) {
    rawSum += analogRead(SOLAR_PIN);
    mvSum += analogReadMilliVolts(SOLAR_PIN);
    delay(5);
  }
  float raw = rawSum / SOLAR_ADC_SAMPLES;
  float mv = mvSum / SOLAR_ADC_SAMPLES;
  return {raw, mv, raw >= 1 && raw < 4090 && mv >= 150 && mv < 3100};
}

// ===== Temperature sensors =====
Adafruit_BMP280 bmp280;
Adafruit_BMP085 bmp180;

bool bmp280_ok = false;
bool bmp180_ok = false;
bool motorRunning = false;
bool pwmReady = false;
int motorSpeed = 128; // Start at 50% duty by default

// ===== Motor control =====
void motorStart(int speed) {
  if (!pwmReady) return;
  motorSpeed = constrain(speed, 0, 255);
  digitalWrite(BIN1, HIGH);  // One direction only: Start
  digitalWrite(BIN2, LOW);
  ledcWrite(PWMB, motorSpeed);
  motorRunning = true;
}

void motorStop() {
  if (pwmReady) ledcWrite(PWMB, 0);
  digitalWrite(BIN1, LOW);
  digitalWrite(BIN2, LOW);
  motorRunning = false;
}

// ===== Setup =====
void setup() {
  Serial.begin(115200);
  delay(500);
  analogReadResolution(12);
  analogSetPinAttenuation(SOLAR_PIN, ADC_11db);

  pinMode(BIN1, OUTPUT);
  pinMode(BIN2, OUTPUT);
  pwmReady = ledcAttachChannel(PWMB, MOTOR_FREQ, MOTOR_RES, MOTOR_CH);
  if (!pwmReady) {
    Serial.println("PWM тохируулахад алдаа гарлаа!");
  }
  motorStop();

  Wire.begin(21, 22);

  if (bmp280.begin(0x76) || bmp280.begin(0x77)) {
    bmp280_ok = true;
    Serial.println("BMP280: гаралтын температурын мэдрэгч холбогдлоо.");
  } else {
    Serial.println("BMP280 олдсонгүй.");
  }

  if (bmp180.begin()) {
    bmp180_ok = true;
    Serial.println("BMP180: оролтын температурын мэдрэгч холбогдлоо.");
  } else {
    Serial.println("BMP180 олдсонгүй.");
  }

  Serial.println("Wi-Fi-д холбогдож байна...");
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
#ifdef HEATER_API_URL
  configTime(0, 0, "pool.ntp.org", "time.nist.gov");
#endif
}

#ifdef HEATER_API_URL
String lastAppliedCommand;

void syncCloud() {
  WiFiClientSecure tls;
  tls.setCACert(HEATER_ROOT_CA);
  tls.setHandshakeTimeout(3);
  HTTPClient http;
  if (!http.begin(tls, HEATER_API_URL)) return;

  http.setConnectTimeout(2500);
  http.setTimeout(4000);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("Authorization", String("Bearer ") + HEATER_DEVICE_TOKEN);

  JsonDocument report;
  float input = bmp180_ok ? bmp180.readTemperature() : NAN;
  float output = bmp280_ok ? bmp280.readTemperature() : NAN;
  if (isfinite(input)) report["input_temp"] = input;
  else report["input_temp"] = nullptr;
  if (isfinite(output)) report["output_temp"] = output;
  else report["output_temp"] = nullptr;
  SolarReading solar = readSolar();
  report["solar_raw"] = solar.raw;
  report["solar_voltage_mv"] = solar.mv;
  report["solar_measurement_valid"] = solar.valid;
  Serial.printf("Solar RAW: %.1f | Voltage: %.2f mV | Valid: %s\n",
                solar.raw, solar.mv, solar.valid ? "yes" : "no");
  report["running"] = motorRunning;
  report["speed"] = motorSpeed;
  if (lastAppliedCommand.length()) report["ack"] = lastAppliedCommand;
  else report["ack"] = nullptr;

  String payload;
  serializeJson(report, payload);
  int status = http.POST(payload);
  Serial.printf("API HTTP %d | input: %s C | output: %s C\n", status,
                isfinite(input) ? String(input, 1).c_str() : "--",
                isfinite(output) ? String(output, 1).c_str() : "--");
  if (status == HTTP_CODE_OK) {
    JsonDocument command;
    if (!deserializeJson(command, http.getString())) {
      if (command["solar_saved"].is<bool>() && !command["solar_saved"].as<bool>()) {
        Serial.println("Solar sample NOT saved: automatic migration may be pending.");
      } else if (command["solar_saved"].is<bool>() && command["solar_saved"].as<bool>()) {
        Serial.println("Solar sample SAVED");
      }
      const char* id = command["id"] | "";
      String action = command["action"] | "";
      int speed = command["speed"] | -1;
      if (strlen(id) == 36 && lastAppliedCommand != id &&
          (speed == 64 || speed == 85 || speed == 128 || speed == 170 || speed == 191 || speed == 255)) {
        if (action == "start") {
          if (!pwmReady) {
            http.end();
            return;
          }
          motorStart(speed);
        } else if (action == "stop") {
          motorStop();
        } else if (action == "speed") {
          motorSpeed = speed;
          if (motorRunning) motorStart(speed);
        } else {
          http.end();
          return;
        }
        lastAppliedCommand = id;
      }
    }
  } else {
    Serial.printf("Cloud sync HTTP %d\n", status);
  }
  http.end();
}
#endif

void loop() {
  static bool wasConnected = false;
  bool connected = WiFi.status() == WL_CONNECTED;
  if (connected && !wasConnected) {
    Serial.print("ESP32 IP: ");
    Serial.println(WiFi.localIP());
  }
  wasConnected = connected;

#ifdef HEATER_API_URL
  static unsigned long lastSync = 0;
  if (connected && time(nullptr) > 1700000000 && millis() - lastSync >= 10000) {
    lastSync = millis();
    syncCloud();
  }
#endif
  delay(1);
}

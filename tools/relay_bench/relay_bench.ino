#include <Arduino.h>
#include <ctype.h>
#include <string.h>

// Standalone test with the charger and mains disconnected.
constexpr uint8_t PIN_RELAY = 13;
constexpr uint8_t PIN_BUZZER = 5;
constexpr uint8_t PIN_LED_G = 6;
constexpr uint8_t PIN_LED_Y = 7;
constexpr uint8_t PIN_LED_R = 15;

enum Mode { IDLE, GREEN, YELLOW, RED };
Mode mode = IDLE;
char command[16];
uint8_t commandLength = 0;
bool commandTooLong = false;
unsigned long lastByteAt = 0;
unsigned long yellowStartedAt = 0;

void setMode(Mode nextMode) {
  // GPIO13 drives the active-low module input. This is a coil command.
  digitalWrite(PIN_RELAY, nextMode == GREEN ? LOW : HIGH);
  mode = nextMode;
  if (mode == YELLOW) yellowStartedAt = millis();
}

void runCommand() {
  if (commandLength == 0 && !commandTooLong) return;
  command[commandLength] = '\0';

  if (!commandTooLong && strcmp(command, "red") == 0) {
    setMode(RED);
    Serial.println(F("[RED] Coil commanded OFF. Cutoff latched."));
  } else if (!commandTooLong && strcmp(command, "off") == 0) {
    setMode(mode == RED ? RED : IDLE);
    Serial.println(F("[OFF] Coil commanded OFF."));
  } else if (!commandTooLong && strcmp(command, "reset") == 0) {
    setMode(IDLE);
    Serial.println(F("[RESET] Coil remains OFF. Send green to energize."));
  } else if (!commandTooLong && strcmp(command, "yellow") == 0) {
    if (mode != RED) setMode(YELLOW);
    Serial.println(F("[STOP] Coil commanded OFF."));
  } else if (!commandTooLong && strcmp(command, "green") == 0) {
    if (mode == RED) {
      Serial.println(F("[RED] Coil remains OFF. Send reset to clear the cutoff."));
    } else {
      setMode(GREEN);
      Serial.println(F("[GREEN] Coil commanded ON."));
    }
  } else {
    Serial.println(F("[ERROR] Type green, yellow, red, off, or reset."));
  }

  commandLength = 0;
  commandTooLong = false;
}

void readSerial() {
  while (Serial.available() > 0) {
    const char input = static_cast<char>(Serial.read());
    const unsigned long now = millis();
    if (now - lastByteAt >= 100) runCommand();
    lastByteAt = now;

    if (input == '\r' || input == '\n') {
      runCommand();
    } else if (commandLength < sizeof(command) - 1) {
      command[commandLength++] = static_cast<char>(tolower(static_cast<unsigned char>(input)));
    } else {
      commandTooLong = true;
    }
  }
  if (millis() - lastByteAt >= 100) runCommand();
}

void setup() {
  digitalWrite(PIN_RELAY, HIGH);
  pinMode(PIN_RELAY, OUTPUT);
  setMode(IDLE);
  pinMode(PIN_BUZZER, OUTPUT);
  pinMode(PIN_LED_G, OUTPUT);
  pinMode(PIN_LED_Y, OUTPUT);
  pinMode(PIN_LED_R, OUTPUT);

  Serial.begin(115200);
  Serial.println(F("[READY] Coil commanded OFF. Type green, yellow, red, off, or reset."));
}

void loop() {
  readSerial();
  const bool yellowPulse = mode == YELLOW && ((millis() - yellowStartedAt) / 250) % 2 == 0;
  digitalWrite(PIN_LED_G, mode == GREEN ? HIGH : LOW);
  digitalWrite(PIN_LED_Y, mode == YELLOW ? HIGH : LOW);
  digitalWrite(PIN_LED_R, mode == RED ? HIGH : LOW);
  digitalWrite(PIN_BUZZER, (mode == RED || yellowPulse) ? HIGH : LOW);
}

/*
 * volvo_sensors.ino — Firmware STM32 para Arduino UNO Q (nodo de carrocería no intrusivo)
 *
 * Lee los 3 sensores del prototipo y transmite tramas seriales codificadas con checksum XOR
 * al lado Linux (Debian) de la placa a 115200 baudios cada 1 segundo:
 *
 *   $VOLVO,<ac_temp_c>,<wc_nivel_pct>,<wc_puerta_abierta>*<CHECKSUM_HEX>\n
 *
 * Dependencias de librerías Arduino:
 *   - OneWire (Paul Stoffregen)
 *   - DallasTemperature (Miles Burton)
 *
 * Seguridad y diseño:
 *   - Sensores completamente independientes y no intrusivos (sin conexión a CAN ni OBD).
 *   - El checksum XOR (8 bits, 2 dígitos hex) permite al puente Debian descartar tramas corruptas.
 */

#include <OneWire.h>
#include <DallasTemperature.h>

// ============================================================================
// Configuración de pines y calibración física (ajustar según cableado real)
// ============================================================================

// Puerto serial hacia el MPU (Debian). Cambiar a Serial1 si el puente MCU<->MPU usa UART dedicado.
#define SERIAL_BRIDGE Serial

constexpr unsigned long SERIAL_BAUD = 115200UL;
constexpr unsigned long SAMPLE_INTERVAL_MS = 1000UL;

// 1. Sensor de temperatura DS18B20 (salida difusor A/C)
constexpr uint8_t PIN_DS18B20 = 2;

// 2. Sensor ultrasónico JSN-SR04T / HC-SR04 (nivel del tanque del sanitario)
constexpr uint8_t PIN_ULTRASONIC_TRIG = 4;
constexpr uint8_t PIN_ULTRASONIC_ECHO = 5;

// Calibración del tanque (en centímetros desde el sensor en la tapa):
// - TANK_EMPTY_DIST_CM: distancia medida cuando el tanque está vacío (0 %).
// - TANK_FULL_DIST_CM:  distancia medida cuando el tanque está lleno (100 %).
constexpr float TANK_EMPTY_DIST_CM = 60.0f;
constexpr float TANK_FULL_DIST_CM = 10.0f;
constexpr unsigned long ULTRASONIC_TIMEOUT_US = 30000UL;  // ~5 m máx.
constexpr uint8_t ULTRASONIC_SAMPLES = 3;

// 3. Switch magnético reed (puerta del sanitario)
// Con INPUT_PULLUP: imán cerca (puerta cerrada) -> LOW; puerta abierta -> HIGH.
constexpr uint8_t PIN_REED_SWITCH = 6;
constexpr int REED_OPEN_STATE = HIGH;

// Límites válidos del contrato (shared/contracts/telemetry.schema.json)
constexpr float AC_TEMP_MIN_C = -40.0f;
constexpr float AC_TEMP_MAX_C = 85.0f;

// ============================================================================
// Instancias de sensores y estado
// ============================================================================

OneWire oneWire(PIN_DS18B20);
DallasTemperature tempSensor(&oneWire);

unsigned long lastSampleMs = 0;

// ============================================================================
// Funciones auxiliares de lectura y codificación
// ============================================================================

uint8_t computeXorChecksum(const char* body) {
  uint8_t cs = 0;
  while (*body != '\0') {
    cs ^= static_cast<uint8_t>(*body);
    ++body;
  }
  return cs;
}

bool readAcTemperatureC(float& outTempC) {
  tempSensor.requestTemperatures();
  float temp = tempSensor.getTempCByIndex(0);
  if (temp == DEVICE_DISCONNECTED_C || isnan(temp)) {
    return false;
  }
  if (temp < AC_TEMP_MIN_C || temp > AC_TEMP_MAX_C) {
    return false;
  }
  outTempC = temp;
  return true;
}

float readSingleUltrasonicCm() {
  digitalWrite(PIN_ULTRASONIC_TRIG, LOW);
  delayMicroseconds(2);
  digitalWrite(PIN_ULTRASONIC_TRIG, HIGH);
  delayMicroseconds(10);
  digitalWrite(PIN_ULTRASONIC_TRIG, LOW);

  unsigned long durationUs = pulseIn(PIN_ULTRASONIC_ECHO, HIGH, ULTRASONIC_TIMEOUT_US);
  if (durationUs == 0) {
    return -1.0f;
  }
  // Velocidad del sonido ~0.0343 cm/us (ida y vuelta -> dividir entre 2)
  return (static_cast<float>(durationUs) * 0.0343f) * 0.5f;
}

bool readWcLevelPct(float& outLevelPct) {
  float sumCm = 0.0f;
  uint8_t validCount = 0;

  for (uint8_t i = 0; i < ULTRASONIC_SAMPLES; ++i) {
    float distCm = readSingleUltrasonicCm();
    if (distCm > 0.0f) {
      sumCm += distCm;
      ++validCount;
    }
    delay(25);
  }

  if (validCount == 0) {
    return false;
  }

  float avgCm = sumCm / static_cast<float>(validCount);
  float spanCm = TANK_EMPTY_DIST_CM - TANK_FULL_DIST_CM;
  if (spanCm <= 0.0f) {
    return false;
  }

  float pct = ((TANK_EMPTY_DIST_CM - avgCm) / spanCm) * 100.0f;
  if (pct < 0.0f) {
    pct = 0.0f;
  } else if (pct > 100.0f) {
    pct = 100.0f;
  }

  outLevelPct = pct;
  return true;
}

bool readWcDoorOpen() {
  return digitalRead(PIN_REED_SWITCH) == REED_OPEN_STATE;
}

void emitTelemetryFrame(float acTempC, float wcLevelPct, bool wcDoorOpen) {
  char tempBuf[12];
  char nivelBuf[12];
  dtostrf(acTempC, 1, 1, tempBuf);
  dtostrf(wcLevelPct, 1, 1, nivelBuf);

  char body[64];
  snprintf(
      body,
      sizeof(body),
      "VOLVO,%s,%s,%s",
      tempBuf,
      nivelBuf,
      wcDoorOpen ? "true" : "false"
  );

  uint8_t cs = computeXorChecksum(body);
  char frame[80];
  snprintf(frame, sizeof(frame), "$%s*%02X\n", body, cs);
  SERIAL_BRIDGE.print(frame);
}

// ============================================================================
// Ciclo principal Arduino
// ============================================================================

void setup() {
  SERIAL_BRIDGE.begin(SERIAL_BAUD);

  pinMode(PIN_ULTRASONIC_TRIG, OUTPUT);
  digitalWrite(PIN_ULTRASONIC_TRIG, LOW);
  pinMode(PIN_ULTRASONIC_ECHO, INPUT);

  pinMode(PIN_REED_SWITCH, INPUT_PULLUP);

  tempSensor.begin();
}

void loop() {
  unsigned long now = millis();
  if (now - lastSampleMs < SAMPLE_INTERVAL_MS) {
    return;
  }
  lastSampleMs = now;

  float acTempC = 0.0f;
  float wcLevelPct = 0.0f;
  bool tempOk = readAcTemperatureC(acTempC);
  bool nivelOk = readWcLevelPct(wcLevelPct);
  bool wcDoorOpen = readWcDoorOpen();

  // Solo emite la trama si las lecturas analógicas son válidas; evita enviar datos corruptos.
  if (tempOk && nivelOk) {
    emitTelemetryFrame(acTempC, wcLevelPct, wcDoorOpen);
  }
}

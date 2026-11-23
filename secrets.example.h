#pragma once

#define WIFI_SSID "YOUR_WIFI_NAME"
#define WIFI_PASSWORD "YOUR_WIFI_PASSWORD"

// Uncomment after the Vercel API is deployed.
// #define HEATER_API_URL "https://YOUR_PROJECT.vercel.app/api/data"
#define HEATER_DEVICE_TOKEN "REPLACE_WITH_THE_DEVICE_TOKEN"
static const char HEATER_ROOT_CA[] = R"PEM(
-----BEGIN CERTIFICATE-----
REPLACE_WITH_THE_TRUSTED_ROOT_CERTIFICATE_PEM
-----END CERTIFICATE-----
)PEM";

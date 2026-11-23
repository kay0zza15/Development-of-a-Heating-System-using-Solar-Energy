# Нарны энерги ашигласан халаагуур

ESP32 нь BMP180, BMP280 мэдрэгчийн утга, PWM тохиргоо, сэнсний командын төлөвийг 5 секунд тутам HTTPS-ээр Vercel API руу илгээнэ. API нь Neon PostgreSQL-д өгөгдлийг хадгалж, хүлээгдэж буй командыг ESP32-д буцаана. Vercel дээрх вебийг утас болон компьютерийн браузераар нээнэ.

## Neon PostgreSQL

1. Neon SQL Editor дээр ашиглах branch болон database-аа сонгоод хүснэгт үүсгэх эрхтэй дүрээр [schema.sql](global-web/schema.sql)-ийг ажиллуулна.
2. Схемийг суулгасан дүрээр доорх SQL-ийг нэг удаа ажиллуулж, API-д зориулсан `heater_api` login дүр, хүснэгтийн эрх болон RLS policy-г тохируулна. `<generated-password>`-ийг үүсгэсэн нууц үгээр солино.

```sql
create role heater_api login password '<generated-password>';
grant usage on schema public to heater_api;
grant select, update on public.heater_state to heater_api;
grant select on public.heater_history to heater_api;

create policy heater_api_state_read on public.heater_state
  for select to heater_api using (id = 1);
create policy heater_api_state_update on public.heater_state
  for update to heater_api using (id = 1) with check (id = 1);
create policy heater_api_history_read on public.heater_history
  for select to heater_api using (true);
```

3. Neon-ийн **Connect** хэсгээс тухайн database болон API-ийн login дүрийг сонгож connection string авна.
4. Температурын түүхийг 30 секундийн интервал бүрд нэг удаа хадгална. Веб дээр сүүлийн нэг цагийг харуулна. ESP32 хэмжилт илгээхэд trigger нь 24 цагаас хуучин мөрүүдийг цэвэрлэнэ.

## Vercel

1. GitHub репозитороо Vercel-д импортлоод **Root Directory**-г `global-web` болгоно.
2. Production орчинд дараах environment variables тохируулна.

| Нэр | Утга |
| --- | --- |
| `DATABASE_URL` | Neon PostgreSQL connection string, жишээ нь `postgresql://heater_api:<password>@<neon-host>/<database>?sslmode=require` |
| `HEATER_DEVICE_TOKEN` | ESP32-д зориулсан 32-оос дээш тэмдэгттэй санамсаргүй нууц түлхүүр |
| `HEATER_OPERATOR_TOKEN` | Вебээр нэвтрэхэд ашиглах тусдаа 32-оос дээш тэмдэгттэй санамсаргүй нууц түлхүүр |

Санамсаргүй түлхүүр үүсгэх командыг хоёр удаа ажиллуулна.

```sh
node -p "require('node:crypto').randomBytes(32).toString('hex')"
```

3. Deploy хийж үндсэн HTTPS хаягийг авна. Веб дээр операторын түлхүүрээр нэвтэрнэ. Түлхүүр нь браузерын тухайн хуудасны санах ойд хадгалагдана.

Браузерын хаягийн мөрөөс `/api/data`-г шууд нээхэд операторын `Authorization: Bearer <HEATER_OPERATOR_TOKEN>` толгой илгээгдэхгүй тул HTTP 401, `{"error":"Unauthorized"}` буцаана. Самбарыг шалгахдаа Vercel-ийн нүүр хуудсыг нээгээд операторын түлхүүрээр нэвтэрнэ.

## ESP32

1. Arduino IDE-д ESP32 Arduino Core 3.x, ArduinoJson 7, Adafruit BMP280 Library, Adafruit BMP085 Library суулгана.
2. `secrets.example.h`-ийг `secrets.h` нэрээр хуулна. Wi-Fi мэдээлэл, Production-тэй ижил `HEATER_DEVICE_TOKEN`, Vercel-ийн `https://.../api/data` хаягийг тохируулна. Серверийн TLS сертификатын гинжийг баталгаажуулдаг root CA-ийн PEM утгыг `HEATER_ROOT_CA`-д оруулна. URL-ийн мөрийн тайлбарыг арилгаж cloud холболтыг идэвхжүүлнэ.
3. `Narnii_Energi_Halaaguur_Web_Design.ino` болон `secrets.h`-ийг нэг sketch хавтаст байлгаж ESP32 руу upload хийнэ. Arduino IDE шаардвал хавтасны нэрийг `Narnii_Energi_Halaaguur_Web_Design` болгоно.
4. Serial Monitor-оо 115200 baud дээр нээнэ. Веб дээр сүүлийн хэмжилт, сэнсний төлөв гарсны дараа хурд сонгож, асаах болон зогсоох командыг шалгана.

Веб сервер Vercel дээр ажиллана. ESP32 нь холбоог өөрөө эхлүүлдэг тул router дээр port forwarding хийх шаардлагагүй. ESP32-ийн баталгаажуулалт ирэхэд веб команд хэрэгжсэн гэж харуулна. Холболт тасарвал сэнс хамгийн сүүлд тохируулсан төлөвөө хадгална.

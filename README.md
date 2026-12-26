# Juletræsturen

Mobilwebapp til at fordele indsamling af juletræer i Herslev, Taulov og Skærbæk.

## Lokal start

Appen er ren HTML/CSS/JavaScript og kan køres med:

```powershell
python -m http.server 8080
```

Åbn `http://localhost:8080`.

Uden Supabase-konfiguration fungerer appen i demo-mode i browserens lokale lager.

## Supabase

1. Opret et gratis Supabase-projekt.
2. Kør `supabase/schema.sql` i SQL editor.
3. Sæt `supabaseUrl` og `supabaseAnonKey` i `config.js`.
4. Sæt admin-PIN direkte i Supabase SQL editor (mindst 8 tegn). PIN'en må aldrig stå i repoet:

   ```sql
   insert into private.admin_settings (pin) values ('DIN-HEMMELIGE-PIN')
   on conflict (id) do update set pin = excluded.pin;
   ```

   Kør samme sætning igen for at skifte PIN.

5. Sæt den fælles adgangskode, som alle hjælpere skal bruge for at logge ind (kræver at PIN'en fra trin 4 er sat):

   ```sql
   update private.admin_settings set user_password = 'FÆLLES-ADGANGSKODE';
   ```

   Kør samme sætning igen for at skifte adgangskode. Alle hjælpere bliver så sendt tilbage til login.

Browseren kan ikke læse eller skrive tabellen direkte. Alt går gennem funktionerne i `schema.sql`, som tjekker hjælperens id eller admin-PIN'en.

### Chat

Hjælperne kan skrive sammen i chatten. Beskederne ligger i `chat_messages`, og de seneste 100 vises. Findes databasen allerede, så kør hele `supabase/schema.sql` igen for at tilføje chatten; ruter, PIN og adgangskode bevares.

Administratoren kan læse og skrive i chatten fra Admin-visningen under navnet "Admin". Hjælpere kan ikke skrive under det navn.

Slet alle beskeder, fx før en ny sæson, med **Nulstil chat** i Admin-visningen.

### Log ud

**Log ud** frigiver hjælperens igangværende ruter, stopper GPS og sletter appens data i browseren (hjælper-id, navn, adgangskode).

Alle logges automatisk ud 4 timer efter login (`SESSION_MS` i `app.js`). Her beholdes hjælper-id og navn, så hjælperen kan logge ind igen og gøre ruterne færdige.

## Test

Testene kræver Python og Microsoft Edge. De bruger en midlertidig lokal PostgreSQL og rører aldrig den rigtige database.

```powershell
pip install -r tests/requirements.txt
python tests/test_routes.py
python tests/test_chat.py
python tests/test_session.py
```

Browsertestene kan også køres i WebKit, Safaris motor: kør `playwright install webkit`, og sæt miljøvariablen `TEST_BROWSER` til `webkit`.

Hvert script slutter med `ALL OK` eller en liste over de tjek, der fejlede.

## GitHub Pages

1. Opret GitHub-repository og push denne mappe.
2. Gå til **Settings -> Pages**.
3. Vælg **Deploy from a branch**, branch `main`, root.
4. Appens offentlige URL bliver `https://<bruger>.github.io/<repository>/`.

## Hosting-budget

- GitHub Pages: gratis for statisk hosting.
- Supabase free tier: gratis database og API for en begivenhed.
- Leaflet og OpenStreetMap: gratis kort uden billedhosting.
- Google Maps: åbnes kun som navigation fra telefonens egen app.

Forventet mål: dansk domæne omkring 20-100 kr. årligt, mens GitHub Pages og Supabase forbliver gratis indtil trafik eller lagringsgrænser overstiges.

## Næste tekniske trin før begivenheden

- Tilføj præcise koordinater til alle 135 veje og marker færdige ruter som grønne linjer på Leaflet-kortet.
- Kræv Google eller Apple-sign-in for kun at give én bruger lov til at ændre sin egen rute.
- Flyt admin-PIN fra frontend til en autentificeret adminrolle i Supabase.
- Lav en service-plan for backup og test med trafik fra alle deltagere.

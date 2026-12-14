# LIEF Crew App

De bestaande HTML/CSS/JavaScript-stack is behouden. Met de ingevulde projectgegevens gebruikt de app Supabase Auth, Postgres, Realtime en private Storage. Alleen zonder projectgegevens is er een demomodus.

## Lokaal starten

```sh
python3 dev-server.py
```

Open `http://127.0.0.1:8765/`. Zolang `config.js` geen Supabase-projectgegevens bevat, kun je de app als medewerker of manager verkennen. Demowijzigingen verdwijnen bij herladen.
Als poort 8765 al bezet is, start met `python3 dev-server.py 8766` en open poort 8766. E-maillinks verwijzen ook tijdens lokaal testen naar de gepubliceerde app.

## Supabase aansluiten

1. De Project URL en publishable key staan in [`config.js`](config.js).
2. Voer [`supabase/schema.sql`](supabase/schema.sql) alleen bij de eerste inrichting uit in de SQL Editor. Dit maakt de tabellen, RLS-beveiliging, private Storage-bucket en Realtime-publicatie voor taken. Voer het volledige schema niet opnieuw uit als de tabellen en policies al bestaan.
3. Voer [`supabase/seed.sql`](supabase/seed.sql) uit als je de acht fictieve events en tien shifts wilt. Het script maakt geen accounts aan.
   Als je de seed eerder hebt uitgevoerd, voer dan ook [`supabase/update_gvb_events.sql`](supabase/update_gvb_events.sql) uit. Dit zet de vijf bestaande eventrecords op **GVB bedrijfsfeest** (de opbouwdag op **GVB bedrijfsfeest – opbouwdag**) en toont **Thema: Willy Wonka** apart. Het script werkt ook als je de vorige GVB-update al hebt uitgevoerd. Bestaande shifts, aanmeldingen en rollen blijven bestaan. De laatste `select` toont de aangepaste records.
4. Stel onder **Authentication → URL Configuration** de **Site URL** in op `https://liefamsterdam.vercel.app/`. Voeg als **Redirect URLs** exact `https://liefamsterdam.vercel.app/auth/confirmed` en `https://liefamsterdam.vercel.app/auth/reset-password` toe. Gebruik nooit een lokale URL als Site URL van het productieproject.
5. Maak via **Account aanmaken** in de app een account met eigen naam, e-mailadres en wachtwoord. Bevestig het e-mailadres via de ontvangen mail. Nieuwe accounts krijgen door de databasetrigger altijd de rol `employee`.
6. Promoveer uitsluitend een vertrouwde manager via de SQL Editor met diens Auth-gebruikers-ID uit **Authentication → Users**:

   ```sql
   update public.profiles set role = 'manager' where id = 'AUTH-USER-UUID';
   ```

   Managerrechten intrekken kan met `update public.profiles set role = 'employee' where id = 'AUTH-USER-UUID';`. Laat de gebruiker daarna opnieuw inloggen. De app toont de managerfuncties alleen bij `role = 'manager'`; de database staat ingelogde gebruikers niet toe hun eigen rol te wijzigen.

7. Log in met het account. Gebruik nooit een `service_role` of `sb_secret_...` key in browsercode.

**E-mail voor medewerkers:** Supabase verstuurt via de standaard maildienst alleen naar e-mailadressen van projectteamleden en heeft een lage verzendlimiet. Configureer onder **Authentication → SMTP Settings** een eigen SMTP-server voordat medewerkers buiten het projectteam registratie- en herstelmails moeten ontvangen. Na het instellen kan een medewerker op het inlogscherm **Bevestigingsmail opnieuw** kiezen voor een account dat nog niet is bevestigd. Deel SMTP-wachtwoorden niet in de app of chat. Zie de [Supabase-documentatie over e-mailverzending](https://supabase.com/docs/guides/auth/auth-smtp).

De app toont alleen medewerkerfuncties aan medewerkers. Managers krijgen daarnaast event-, shift-, rol-, crew-, taken- en documentenbeheer. Op het managerdashboard opent **Afgeronde shifts** een apart overzicht van alle afgelopen diensten, gekoppelde medewerkers en uren. Eventruimtes, taken en bestanden worden in Supabase door RLS afgeschermd per shift.

## Uren en overuren

Voer na de eerdere migraties [`20261214220000_overtime_requests.sql`](supabase/migrations/20261214220000_overtime_requests.sql) eenmalig uit in Supabase. De bestaande aanmeldingen en uren blijven beschikbaar.

- Ga als medewerker naar **Mijn shifts → Mijn uren** en kies een jaar en maand. Per shift zie je het event, de rol, de startdatum, de werktijden en het urentotaal. Een nachtdienst telt mee op de startdatum.
- Kies **Overuren doorgeven** bij een afgeronde shift en vul je werkelijke start en einde in. De manager kan de aanvraag beoordelen via **Manager → Overuren**. Pas na goedkeuring tellen de nieuwe tijden mee. Een afgewezen aanvraag kun je aanpassen en opnieuw indienen.
- [`overtime_requests.sql`](supabase/tests/overtime_requests.sql) controleert de databaseflow en toegangsrechten binnen een transactie die wordt teruggedraaid. De test gebruikt twee bestaande medewerkerprofielen en één managerprofiel.

## PWA en pushmeldingen activeren

Het officiële logo uit `design-references/image copy Lief Logo 2.png` staat als install-icoon in `public/icons/`. `manifest.webmanifest` en `sw.js` worden door de app geladen. Als de oude Crew/C-snelkoppeling nog het oude icoon toont, verwijder die snelkoppeling en voeg de app opnieuw toe. Op iPhone werken webpushmeldingen vanaf iOS 16.4 als de website via Safari aan het beginscherm is toegevoegd. Gebruik in productie HTTPS. Lokaal werkt `127.0.0.1` als veilige testomgeving.

De code en SQL voor push zijn aanwezig, maar **live push werkt pas na deze Supabase-stappen**:

1. Voer na `schema.sql` de versiebeheer-migratie [`20261118140000_notifications_and_marketplace.sql`](supabase/migrations/20261118140000_notifications_and_marketplace.sql) uit in de Supabase SQL Editor. Deze herhaalbare migratie bevat de bestaande wijzigingen uit [`notifications.sql`](supabase/notifications.sql) en [`crew-ux.sql`](supabase/crew-ux.sql): meldingeninbox en RLS, dienstenmarktplaats met manager-goedkeuring, feedback en de bijbehorende UX-kolommen. Bestaande meldingen, shifts en andere data blijven behouden. Voer `schema.sql` niet opnieuw uit.
   Voer daarna [`20261118170000_marketplace_all_signups.sql`](supabase/migrations/20261118170000_marketplace_all_signups.sql) en [`20261118190000_marketplace_published_guard.sql`](supabase/migrations/20261118190000_marketplace_published_guard.sql) uit. De eerste maakt aanbieden mogelijk voor iedere aangemelde shift, ook zonder toegewezen rol; de tweede controleert dat een shift nog gepubliceerd is wanneer een medewerker interesse toont. De manager moet een overname nog steeds goedkeuren; een vervanger van een nog niet ingedeelde medewerker blijft na goedkeuring ook nog niet ingedeeld.
   Voer tot slot [`20261118210000_completed_shifts_feedback_rating.sql`](supabase/migrations/20261118210000_completed_shifts_feedback_rating.sql) uit. Deze migratie voegt beoordelingen van 1 tot 5 en een feedbacktekst toe zonder bestaande feedback te verwijderen. Een oud positief hartje krijgt score 5; een oud leeg hartje blijft zonder score. Na afloop kunnen medewerkers alleen hun eigen aanmelding en feedback opvragen; managers zien de volledige afgeronde crew.
   Voer daarna [`20261119100000_completed_shift_manager_access.sql`](supabase/migrations/20261119100000_completed_shift_manager_access.sql) uit. Dit houdt eigen afgeronde shifts zichtbaar voor medewerkers en schermt het volledige historische shift- en bezettingsoverzicht af voor managers.
   Voer daarna [`20261119140000_notification_reliability.sql`](supabase/migrations/20261119140000_notification_reliability.sql) uit. Deze migratie bewaart bestaande meldingen en abonnementen, voegt een bezorgstatus per abonnement toe en herstelt notificaties voor taakwijzigingen. Draai `notifications.sql` niet opnieuw over deze migratie heen.
2. De security-smoketest staat in [`supabase/tests/security_rls.sql`](supabase/tests/security_rls.sql). Voer die uit na de migraties in een project met ten minste één medewerker, een tweede account en een manager. De test doet wijzigingen uitsluitend binnen een transactie en rolt die terug.
3. De publieke VAPID-sleutel staat in [`config.js`](config.js). De bijbehorende privésleutel en een willekeurig webhookgeheim zijn lokaal gegenereerd in `/private/tmp/lief-crew-push-secrets.env` met bestandsrechten `600`. Bewaar dit bestand veilig; deel de privésleutel of het webhookgeheim niet in chat, browsercode of Git. Bij een nieuwe computer moet je **dezelfde** VAPID-sleutels blijven gebruiken voor bestaande abonnementen.
4. Koppel de Supabase CLI aan project `wwqyufcpwbrbjcglskko` en stel de vier secrets uit dit bestand in. Voer de commando's uit in de projectmap:

   ```sh
   supabase login
   supabase link --project-ref wwqyufcpwbrbjcglskko
   supabase secrets set --env-file /private/tmp/lief-crew-push-secrets.env
   supabase functions deploy push --no-verify-jwt
   ```

   De function heeft `verify_jwt = false` omdat de database-webhook geen gebruikers-JWT stuurt. De function controleert browseracties zelf met Supabase Auth en de webhook met `PUSH_WEBHOOK_SECRET`. De secret/service key blijft uitsluitend server-side.
5. Maak in Supabase **Database → Webhooks** een webhook `lief-push` op `public.notifications`, alleen voor **INSERT**. Kies als doel de Edge Function **push**. Voeg een HTTP-header `x-lief-webhook-secret` toe met de waarde van `PUSH_WEBHOOK_SECRET` uit het lokale bestand. Laat de standaard JSON-payload van Supabase aan staan. De webhook mag niet rechtstreeks door een browser worden aangeroepen.
   Maak in **Vault** ook de secret `lief_push_webhook_secret` met dezelfde waarde. Voer daarna [`notification_retry_cron.sql`](supabase/notification_retry_cron.sql) uit in de SQL Editor. De cronjob probeert mislukte pushes elke minuut opnieuw, ook als de app gesloten is. Bewaar de secret uitsluitend in Vault en bij de Edge Function.
6. Publiceer de app via HTTPS. Voeg de publicatie-URL ook toe bij **Authentication → URL Configuration**. Open de app als medewerker, ga naar **Profiel → Meldingen** en klik **Meldingen inschakelen**. Op iPhone: installeer eerst de site op het beginscherm en open de geïnstalleerde app.

**Controleren:** klik als medewerker op **Stuur testmelding**. Een manager kan daarna een taak toewijzen, een medewerker bij een shift indelen en een nieuwe conceptshift met rollen publiceren. Elke actie maakt een rij in `notifications`; `delivery_state = sent` betekent dat de pushdienst de melding accepteerde. De inboxmelding blijft zichtbaar als push uit staat; de voorkeuren sturen alleen telefoonpush. Bij problemen: controleer de Edge Function logs, de webhook-logs en `cron.job_run_details` in Supabase. De databaseproef staat in [`notifications_reliability.sql`](supabase/tests/notifications_reliability.sql) en rolt testdata terug.

De voorkeuren voor nieuwe taken, nieuwe shifts, geaccepteerde of gewijzigde shifts, eventmededelingen en documenten staan per gebruiker in Supabase. Een manager kan een urgente taak aan alle ingeschreven crewleden van één shift melden via het selectievakje in het taakformulier. Een gewijzigde belangrijke mededeling in de shiftbriefing meldt ook de ingeschreven crew. Nieuwe shifts starten als concept en sturen pas bij **Publiceer shift** een melding.
De keuze **Meldingen inschakelen** blijft per account op het apparaat bewaard bij opnieuw openen of aanmelden. Als de pushdienst tijdelijk niet bereikbaar is, toont het profiel een herstelstatus en probeert de app opnieuw te verbinden; alleen **Meldingen uitschakelen** zet deze keuze uit.

## Productie-URL en e-maillinks

De app gebruikt voor alle e-maillinks de publieke productie-URL uit [`config.js`](config.js): `https://liefamsterdam.vercel.app`, ook wanneer iemand zich via een lokale ontwikkelserver registreert. Signup stuurt naar `/auth/confirmed`; wachtwoordherstel naar `/auth/reset-password`. De directe routes worden op Vercel via [`vercel.json`](vercel.json) naar de app geleid; lokaal doet `dev-server.py` dit.

1. Zet in Supabase **Authentication → URL Configuration** de **Site URL** op `https://liefamsterdam.vercel.app/` en voeg de twee exacte productie-Redirect URLs uit stap 4 hierboven toe. Verwijder oude lokale of IP-adressen die je niet meer gebruikt. Supabase valt terug op de Site URL als de opgegeven redirect niet is toegestaan.
2. Controleer **Authentication → Email Templates** voor *Confirm signup* en *Reset password*. Gebruik de standaard verificatielink `{{ .ConfirmationURL }}`. Verwijder hardcoded localhost/IP-links en zelfgebouwde links met `{{ .SiteURL }}` die de opgegeven `redirectTo` negeren. Als je een aangepaste template gebruikt, moet die de toegestane redirect volgen.
3. Publiceer deze projectversie opnieuw op Vercel. Controleer in **Vercel → Project → Settings → Environment Variables** dat geen oude URL-variabele of buildstap `config.js` overschrijft. Deze statische app heeft geen servergeheim of aparte URL-variabele in Vercel nodig.
4. Voer de nieuwste notificatie-migratie uit en deploy de `push` Edge Function opnieuw. Nieuwe pushberichten openen de bijbehorende shift, taak of de meldingenpagina. Oude meldingen met hash-links blijven binnen de app werken.

Test daarna op een telefoon met een nieuw medewerkeraccount: aanmelden, mail bevestigen, inloggen, herstelmail aanvragen, wachtwoord wijzigen en opnieuw inloggen. Test met een manager en medewerker tegelijk een nieuwe taak, de knop **Ververs**, de automatische update, een taakpush en een push zonder bestemming. Een live end-to-endtest vereist toegang tot beide accounts en de gepubliceerde Supabase/Vercel-configuratie.

## Huidige grenzen

- De Project URL en publishable key zijn ingesteld, Auth is bereikbaar en de tabellen bestaan. Anonieme toegang tot de tabellen wordt geweigerd. Een volledige test van de ingelogde stromen vereist een medewerkeraccount en een manageraccount; de inhoud van de seed-data is zonder login niet te controleren.
- Zelfregistratie staat aan: elk bevestigd e-mailadres krijgt nu medewerkersrechten. Voor een strikt besloten interne uitrol is daarnaast een uitnodigings- of goedkeuringsstap nodig.
- Bestanden in de demomodus zijn alleen tijdens de huidige browsersessie beschikbaar. In Supabase worden ze in de private bucket `crew-documents` opgeslagen.
- De bestaande mock planner staat nog in `app.js`; de nieuwe app gebruikt `crew.js` als hoofdingang.
- Zonder uitgevoerde `notifications.sql`, gedeployde `push` Edge Function en ingestelde webhook werken de bestaande planning en eventruimtes wel, maar worden geen pushmeldingen afgeleverd.
- Voor de dienstenmarktplaats, feedback, bestandsdeduplicatie en taakdeadlines moet de bestaande migratie `20261118140000_notifications_and_marketplace.sql` zijn uitgevoerd. Voor het aanbieden van aanmeldingen zonder toegewezen rol is ook `20261118170000_marketplace_all_signups.sql` nodig. Voor hartjesscores en het urenoverzicht is `20261118210000_completed_shifts_feedback_rating.sql` nodig. Voor de afscherming van het volledige historische manageroverzicht is ook `20261119100000_completed_shift_manager_access.sql` nodig.

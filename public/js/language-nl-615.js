// Dutch translations of the fixed error texts the server answers with (httpError in lib/, the English source text is the
// key; see language.js). public/js/api.js translates them; bin/test-translations.mjs checks that none is missing.
export const NL_PART615 = {
  // answer check
  'This chat is on Everything free (or has a free machine rule): only an admin can work in it.':
    'Dit gesprek staat op Alles vrij (of heeft een vrije machineregel): alleen een beheerder kan erin werken.',
  'This needs the admin role.': 'Hiervoor is de rol admin nodig.',
  'Unknown chat.': 'Onbekend gesprek.', 'No answer to check here.': 'Hier is geen antwoord om te controleren.',
  'This answer is already being checked.': 'Dit antwoord wordt al gecontroleerd.',
  // Claude configuration, CLAUDE.md and MCP servers
  'Unknown kind; use command, skill or agent.': 'Onbekende soort; gebruik command, skill of agent.',
  'Invalid name: lower-case letters, digits, - and _ (at most 64).': 'Ongeldige naam: kleine letters, cijfers, - en _ (hooguit 64).',
  'Frontmatter must start on the first line.': 'Frontmatter moet op de eerste regel beginnen.',
  'The frontmatter is not closed with ---.': 'De frontmatter is niet afgesloten met ---.',
  'The frontmatter holds an unusual line break (a lone carriage return or a Unicode line separator).': 'De frontmatter bevat een ongewoon regeleinde (een losse carriage return of een Unicode-regelscheider).',
  'This entry does not exist.': 'Dit onderdeel bestaat niet.',
  'Only full, normalised paths (no ..).': 'Alleen volledige, genormaliseerde paden (geen ..).',
  'Only files named CLAUDE.md or CLAUDE.local.md.': 'Alleen bestanden met de naam CLAUDE.md of CLAUDE.local.md.',
  'This path is outside the allowed folders.': 'Dit pad ligt buiten de toegestane mappen.',
  "Not in Steward's data or config folder.": 'Niet in de data- of configuratiemap van Steward.',
  'This path is on the secret list.': 'Dit pad staat op de lijst met geheimen.',
  'It contains something that looks like a secret (password, token, key); instructions are no place for it.':
    'Er staat iets in dat op een geheim lijkt (wachtwoord, token, sleutel); instructies zijn daar geen plek voor.',
  'A new CLAUDE.md can only be created at one of the listed places.': 'Een nieuwe CLAUDE.md kan alleen op een van de genoemde plekken worden gemaakt.',
  'This file is shown masked and cannot be edited here.': 'Dit bestand wordt gemaskeerd getoond en is hier niet te bewerken.',
  "The MCP configuration may not live in Steward's config or data folder.": 'De MCP-configuratie mag niet in de configuratie- of datamap van Steward staan.',
  'The server must be a JSON object.': 'De server moet een JSON-object zijn.', 'type: stdio, http or sse.': 'type: stdio, http of sse.',
  'url: not a valid URL.': 'url: geen geldige URL.', 'url: only http or https.': 'url: alleen http of https.',
  'url: no user or password in the URL; use a header.': 'url: geen gebruiker of wachtwoord in de URL; gebruik een header.',
  'Invalid name: letters, digits, - _ . (at most 64).': 'Ongeldige naam: letters, cijfers, - _ . (hooguit 64).',
  'The server definition is too large.': 'De serverdefinitie is te groot.', 'Not valid JSON.': 'Geen geldige JSON.',
  'Expected { "mcpServers": { … } }.': 'Verwacht: { "mcpServers": { … } }.',
  'Not confirmed, or the server changed after confirming: check the command again.':
    'Niet bevestigd, of de server is na het bevestigen gewijzigd: controleer het commando opnieuw.',
  'Type the name of the server to confirm.': 'Typ de naam van de server om te bevestigen.', 'Unknown MCP server.': 'Onbekende MCP-server.',
  // code review
  'Invalid review id.': 'Ongeldig review-id.', 'No such review.': 'Deze review bestaat niet.', 'No such project.': 'Dit project bestaat niet.',
  'This project is switched off.': 'Dit project staat uit.', 'Unknown range.': 'Onbekend bereik.', 'This project has no copies folder.': 'Dit project heeft geen map met kopieën.',
  'Invalid version.': 'Ongeldige versie.', 'The code review is not available on this server.': 'De codereview is op deze server niet beschikbaar.',
  'This project has not been allowed for the Gemini code review yet.': 'Dit project is nog niet vrijgegeven voor de codereview door Gemini.',
  'A code review is already running; one at a time.': 'Er loopt al een codereview; één tegelijk.',
  'The daily limit of code reviews is reached; try again tomorrow.': 'De daglimiet voor codereviews is bereikt; probeer het morgen opnieuw.',
  'Nothing to review in this range (no allowed source files changed).': 'Niets te reviewen in dit bereik (geen toegestane bronbestanden gewijzigd).',
  'This review is not running.': 'Deze review loopt niet.', 'This review is still running.': 'Deze review loopt nog.',
  'No such finding.': 'Deze bevinding bestaat niet.', 'This finding already has a ticket.': 'Deze bevinding heeft al een ticket.',
  'Confirm first: the code goes (scrubbed) to Google.': 'Eerst bevestigen: de code gaat (geschoond) naar Google.',
  'Forgejo did not take the ticket; try again later.': 'Forgejo nam het ticket niet aan; probeer het later opnieuw.',
  // files and issues
  'This file contains secrets and is not shown here.': 'Dit bestand bevat geheimen en wordt hier niet getoond.',
  'Only full paths (starting with /).': 'Alleen volledige paden (beginnend met /).',
  'Invalid issue number.': 'Ongeldig issuenummer.', 'Forgejo is not set up.': 'Forgejo is niet ingesteld.',
  'An empty comment.': 'Een lege reactie.', 'The comment is too long.': 'De reactie is te lang.',
  // Gemini review of a work plan
  'Gemini review is not available on this server.': 'De Gemini-review is op deze server niet beschikbaar.',
  'This work plan is running; a review can start when the run has ended.': 'Dit werkplan loopt; een review kan starten als het klaar is.',
  'This work plan contains something that looks like a secret; it is not sent for review.':
    'In dit werkplan staat iets dat op een geheim lijkt; het wordt niet verstuurd voor review.',
  'A Gemini review series is already running on this plan.': 'Er loopt al een Gemini-reviewreeks op dit plan.',
  'A Gemini review series is already running on another plan; one at a time.': 'Er loopt al een Gemini-reviewreeks op een ander plan; één tegelijk.',
  'Too many review series this hour; try again later.': 'Te veel reviewreeksen dit uur; probeer het later opnieuw.',
  'No review series is running on this plan.': 'Er loopt geen reviewreeks op dit plan.', 'Invalid round.': 'Ongeldige ronde.',
  'This round does not exist (any more).': 'Deze ronde bestaat niet (meer).',
  'There is no review series to go back from.': 'Er is geen reviewreeks om van terug te gaan.',
  'The copy from before the series is gone.': 'De kopie van vóór de reeks is weg.', 'This round did not change the plan.': 'Deze ronde heeft het plan niet gewijzigd.',
  'That version of the plan is no longer kept.': 'Die versie van het plan wordt niet meer bewaard.',
  'A review series is running; restore when it has ended.': 'Er loopt een reviewreeks; zet terug als die klaar is.',
  'The plan was changed after the review; confirm to restore anyway (the current version is kept in the versions).':
    'Het plan is na de review gewijzigd; bevestig om toch terug te zetten (de huidige versie blijft bewaard bij de versies).',
  'The plan was changed after the series; confirm to restore anyway (the current version is kept in the versions).':
    'Het plan is na de reeks gewijzigd; bevestig om toch terug te zetten (de huidige versie blijft bewaard bij de versies).',
  // git view and files with versions
  'Not the top folder of a git work tree.': 'Niet de bovenste map van een git-werkboom.',
  'That folder is not configured for the git view.': 'Die map is niet ingesteld voor de git-weergave.', 'Unknown mode.': 'Onbekende modus.',
  'Give two valid revisions (a and b).': 'Geef twee geldige revisies (a en b).',
  'The git config of that folder could not be read.': 'De git-configuratie van die map is niet te lezen.',
  'Invalid path.': 'Ongeldig pad.', 'Only absolute paths.': 'Alleen absolute paden.',
  'The path may not contain .. or empty segments.': 'Het pad mag geen .. of lege delen bevatten.',
  'This path is outside the allowed folder.': 'Dit pad ligt buiten de toegestane map.',
  'A symbolic link in the path is not followed.': 'Een symbolische link in het pad wordt niet gevolgd.',
  'Not a regular file.': 'Geen gewoon bestand.', 'A step in the path is not a folder.': 'Een deel van het pad is geen map.',
  'The allowed folder does not exist.': 'De toegestane map bestaat niet.', 'This file already exists; reload it first.': 'Dit bestand bestaat al; laad het eerst opnieuw.',
  'This file does not exist.': 'Dit bestand bestaat niet.', 'Changed in the meantime; reload first.': 'Ondertussen gewijzigd; laad eerst opnieuw.',
  'Changed in the meantime; reload and make your change again.': 'Ondertussen gewijzigd; laad opnieuw en maak je wijziging nog eens.',
  'This file no longer exists.': 'Dit bestand bestaat niet meer.', 'Unknown version.': 'Onbekende versie.',
  // work plans
  'Invalid name: only letters, digits, - _ . and ending in .md.': 'Ongeldige naam: alleen letters, cijfers, - _ . en eindigend op .md.',
  'This work plan does not exist.': 'Dit werkplan bestaat niet.', 'This file lies outside the work plan directory.': 'Dit bestand ligt buiten de map met werkplannen.',
  'This is not a file.': 'Dit is geen bestand.', 'This version does not exist.': 'Deze versie bestaat niet.',
  'This version lies outside the version directory.': 'Deze versie ligt buiten de map met versies.',
  'Too large (at most 512 kB).': 'Te groot (hooguit 512 kB).', 'An empty work plan cannot be saved.': 'Een leeg werkplan kan niet worden opgeslagen.',
  'It contains something that looks like a secret (password, token, key). Secrets do not belong in a work plan; remove it.':
    'Er staat iets in dat op een geheim lijkt (wachtwoord, token, sleutel). Geheimen horen niet in een werkplan; haal het weg.',
  'Changed in the meantime: the plan on disk is not the version this change was made for.':
    'Ondertussen gewijzigd: het plan op schijf is niet de versie waarvoor deze wijziging is gemaakt.',
  'Changed in the meantime (by Claude or a running work plan?). Reload the plan and make your change again.':
    'Ondertussen gewijzigd (door Claude of een lopend werkplan?). Laad het plan opnieuw en maak je wijziging nog eens.',
  'This work plan is shown masked and cannot be edited here.': 'Dit werkplan wordt gemaskeerd getoond en is hier niet te bewerken.',
  // code review, tickets and Gemini review
  'This is not what you checked: the range or the code has changed since. Nothing was sent; check the range again.':
    'Dit is niet wat je hebt gecontroleerd: het bereik of de code is intussen gewijzigd. Er is niets verstuurd; controleer het bereik opnieuw.',
  'A ticket action of this review is still running.': 'Er loopt nog een ticketactie van deze review.',
  'This work plan is running; restore when the run has ended.': 'Dit werkplan loopt; zet terug als de uitvoering klaar is.',
  // memory notes
  'This name looks like a file with secrets; choose another one.': 'Deze naam lijkt op een bestand met geheimen; kies een andere.',
  'This note cannot be read.': 'Deze notitie kan niet worden gelezen.', 'This note cannot be read or written.': 'Deze notitie kan niet worden gelezen of geschreven.',
  'This note is a symbolic link; links are not followed.': 'Deze notitie is een symbolische link; links worden niet gevolgd.',
  'This note is not a regular file.': 'Deze notitie is geen gewoon bestand.', 'This note lies outside the memory folder.': 'Deze notitie ligt buiten de geheugenmap.',
  'Too large (at most 200 kB).': 'Te groot (hooguit 200 kB).', 'This note does not exist.': 'Deze notitie bestaat niet.',
  'It contains something that looks like a secret (password, token, key). Secrets do not belong in the memory; remove it.':
    'Er staat iets in dat op een geheim lijkt (wachtwoord, token, sleutel). Geheimen horen niet in het geheugen; haal het weg.',
  'A note with that name already exists.': 'Er bestaat al een notitie met die naam.', 'This note no longer exists.': 'Deze notitie bestaat niet meer.',
  'Changed in the meantime (by Claude?). Reload the note and make your change again.':
    'Ondertussen gewijzigd (door Claude?). Laad de notitie opnieuw en maak je wijziging nog eens.',
  'This note is shown masked and cannot be edited here.': 'Deze notitie wordt gemaskeerd getoond en is hier niet te bewerken.',
  'The index (MEMORY.md) cannot be removed.': 'De index (MEMORY.md) kan niet worden verwijderd.',
  'This file is not valid UTF-8; change it in the terminal.': 'Dit bestand is geen geldige UTF-8; wijzig het in de terminal.',
  'This message does not belong to this chat.': 'Dit bericht hoort niet bij deze chat.',
  'The new text of this Edit (all occurrences) is now in the file more or less often than it was put there; restoring is ambiguous. Rewind to this turn to get the whole file back.':
    'De nieuwe tekst van deze bewerking (alle plekken) staat nu vaker of minder vaak in het bestand dan hij erin is gezet; terugzetten is niet eenduidig. Spoel terug tot deze beurt om het hele bestand terug te krijgen.',
  // users page
  'password (at least {m} characters)': 'wachtwoord (minstens {m} tekens)',
  'The password needs at least {n} characters.': 'Het wachtwoord moet minstens {n} tekens hebben.',
};

// Dutch translations of the Claude configuration page (/claude-config); own file so part 2 stays under the size limit.
export const NL_PART14 = {
  // feat-14
  'Claude configuration · Steward': 'Claude-configuratie · Steward', 'Claude configuration': 'Claude-configuratie',
  'Claude configuration sections': 'Onderdelen van de Claude-configuratie', 'Commands, skills, agents': 'Commando\'s, skills, agents', 'Hooks': 'Hooks',
  'Claude configuration: add or import MCP servers, edit commands, skills, agents and CLAUDE.md, view hooks →':
    'Claude-configuratie: MCP-servers toevoegen of importeren, commando\'s, skills, agents en CLAUDE.md bewerken, hooks bekijken →',
  'Deleted. Choose a version below to put it back.': 'Verwijderd. Kies hieronder een versie om het terug te zetten.',
  'user': 'gebruiker', 'user (local)': 'gebruiker (lokaal)', 'project': 'project', 'local': 'lokaal', 'nested': 'genest', 'managed policy': 'beheerd beleid',
  'Steward (local model)': 'Steward (lokaal model)',
  'can approve a tool call': 'kan een toolaanroep goedkeuren', 'runs for every tool': 'draait bij elke tool', 'may hold up every action': 'kan elke actie ophouden',
  'Steward chats load these files too.': 'Steward-gesprekken laden deze bestanden ook.',
  "Steward's own chats start without user settings: CLAUDE.md, skills, commands, agents and hooks here apply to Claude Code in the terminal, not to chats in Steward. MCP servers do apply to Steward chats.":
    'De gesprekken van Steward starten zonder gebruikersinstellingen: CLAUDE.md, skills, commando\'s, agents en hooks hier gelden voor Claude Code in de terminal, niet voor gesprekken in Steward. MCP-servers gelden wel voor Steward-gesprekken.',
  'Servers are stored in {f} (user scope of Claude Code).': 'De servers staan in {f} (gebruikersbereik van Claude Code).',
  "Remove MCP server '{n}' for Steward and Claude Code? Type its name to confirm.": "MCP-server '{n}' weghalen voor Steward en Claude Code? Typ de naam om te bevestigen.",
  '{n} removed.': '{n} is weggehaald.', 'That is not valid JSON.': 'Dat is geen geldige JSON.', 'A server with this name already exists.': 'Er bestaat al een server met deze naam.',
  'Add': 'Toevoegen', "Add MCP server '{n}'? Every chat with it on starts:\n{c}": "MCP-server '{n}' toevoegen? Elk gesprek waarin hij aan staat start:\n{c}",
  '{n} added; testing the connection…': '{n} is toegevoegd; de verbinding wordt getest…',
  'Add a server': 'Server toevoegen', 'Check and show command': 'Controleren en commando tonen', 'Import several ({"mcpServers": …})': 'Meerdere importeren ({"mcpServers": …})',
  'Paste one server as JSON, for example {"command": "npx", "args": ["-y", "some-mcp-server"]} or {"type": "http", "url": "https://…"}. Steward shows the full command before anything is saved.':
    'Plak één server als JSON, bijvoorbeeld {"command": "npx", "args": ["-y", "some-mcp-server"]} of {"type": "http", "url": "https://…"}. Steward toont het volledige commando voordat er iets wordt opgeslagen.',
  'This command starts in every new chat that has the server on. Values of env and headers are hidden (***).': 'Dit commando start in elk nieuw gesprek waarin de server aan staat. Waarden van env en headers zijn verborgen (***).',
  'name': 'naam', 'Name of the server': 'Naam van de server', 'Server as JSON': 'Server als JSON', 'Kind': 'Soort', 'Earlier versions': 'Eerdere versies',
  "Files in the Claude folder. Frontmatter with allowed-tools, hooks, permissionMode or permissions is always refused: it would let tools run without Steward's approval dialog. A change applies to newly started Claude processes.":
    'Bestanden in de Claude-map. Frontmatter met allowed-tools, hooks, permissionMode of permissions wordt altijd geweigerd: daarmee zouden tools draaien zonder het toestemmingsvenster van Steward. Een wijziging geldt voor nieuw gestarte Claude-processen.',
  'Slash commands': 'Slash-commando\'s', 'Skills': 'Skills', 'Subagents': 'Subagents', '+ New': '+ Nieuw', '← Back to the list': '← Terug naar de lijst', 'Restore version': 'Versie terugzetten',
  "CLAUDE.md files in the order in which Claude Code loads them (user, project, local; nested ones when Claude works in that folder). Only files inside the file viewer's allowed folders.":
    'CLAUDE.md-bestanden in de volgorde waarin Claude Code ze laadt (gebruiker, project, lokaal; geneste zodra Claude in die map werkt). Alleen bestanden binnen de toegestane mappen van de bestandsviewer.',
  'Read only. Hooks that can approve a tool call, or hold up every action, are marked.': 'Alleen lezen. Hooks die een toolaanroep kunnen goedkeuren of elke actie kunnen ophouden, zijn gemarkeerd.',
  'link, read only': 'koppeling, alleen lezen', 'does not exist yet': 'bestaat nog niet',
  'This contains something that looks like a secret: it is masked (***) and read-only here.': 'Hierin staat iets wat op een geheim lijkt: het is gemaskeerd (***) en hier alleen te lezen.',
  'Cannot be saved as it is: {r}': 'Kan zo niet worden opgeslagen: {r}', 'This file does not exist yet; saving creates it.': 'Dit bestand bestaat nog niet; opslaan maakt het aan.',
  'Give it a name.': 'Geef het een naam.', 'Saved. It applies to newly started Claude processes.': 'Opgeslagen. Het geldt voor nieuw gestarte Claude-processen.',
  "Delete '{n}'? Steward keeps the last version.": "'{n}' verwijderen? Steward bewaart de laatste versie.",
  'Put this version back? The current content is kept as a version too.': 'Deze versie terugzetten? De huidige inhoud wordt ook als versie bewaard.', 'Version restored.': 'Versie teruggezet.',
  'loaded in Steward chats': 'geladen in Steward-gesprekken', 'not loaded in Steward chats (terminal only)': 'niet geladen in Steward-gesprekken (alleen terminal)', 'No hooks.': 'Geen hooks.',
  // i175-b (#226)
  '⚠ This plan runs unattended, but the access of this chat does not allow what its open items need: {m}. Every permission question would be denied, so it does not start by itself. Choose the access (🔐) to start it.':
    '⚠ Dit plan draait onbewaakt, maar de toegang van deze chat staat niet toe wat de open punten nodig hebben: {m}. Elke permissievraag zou geweigerd worden, dus het start niet vanzelf. Kies de toegang (🔐) om het te starten.',
  '{n} (unknown machine name)': '{n} (onbekende machinenaam)', '{n} (read)': '{n} (lezen)', '{n} (write)': '{n} (schrijven)', '{a}, {b}': '{a}, {b}',
  'Item {p}': 'Punt {p}', 'Full description': 'Volledige omschrijving', 'Skip question': 'Vraag overslaan', 'Open sub-chat': 'Subchat openen',
  'Sub-chats waiting for your go': 'Subchats die op jouw go wachten', '⏸ {n} sub-chat(s) waiting for your go': '⏸ {n} subchat(s) wachten op jouw go',
};

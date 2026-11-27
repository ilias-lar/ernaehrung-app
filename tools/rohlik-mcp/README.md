# Rohlik-Erweiterung für die Claude-App

Lokale Erweiterung (MCP), mit der Claude im Rohlik-Warenkorb suchen und Produkte **in den Warenkorb legen** kann. Sie bestellt nie.

- `rohlik.mcpb` – fertige Erweiterung zum Installieren
- `server.js` / `manifest.json` – Quellcode (keine Abhängigkeiten, Node ≥ 20)

## Installieren (Windows)
1. `rohlik.mcpb` herunterladen.
2. Claude-App → Einstellungen → Erweiterungen → Erweiterte Einstellungen → **Erweiterung installieren** → Datei wählen.
3. Rohlik-E-Mail und Passwort eintragen (werden verschlüsselt gespeichert – nicht im Repo).
4. In den erweiterten Einstellungen **„Integriertes Node.js verwenden“** einschalten.

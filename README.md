# Porter

Ports a game made on Spawn into a GitHub repository with builds for iPhone, Android and desktop.
Its page is index.html (GitHub Pages). Ports and builds run in GitHub Actions.

Porter is your own tool; it is not made by or affiliated with Spawn. It holds no keys: they are this
repository's Actions secrets, which no visitor sees.

Secrets it needs (Settings > Secrets and variables > Actions): SPAWN_TOKEN, PORTER_GH_TOKEN, and for
iPhone builds ASC_API_KEY_P8, ASC_KEY_ID, ASC_ISSUER_ID, APPLE_TEAM_ID.

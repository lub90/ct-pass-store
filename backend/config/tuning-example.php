<?php

// Optional. Copy to tuning.php only if this installation needs different values; leave out what you don't change.
// All values are whole seconds. Allowed keys and ranges: docs/configuration.md, "Tuning".
// Unknown keys or values outside the range stop the backend.
return [
    // Patience with a slow ChurchTools vs. how long a request can hang (default 5, allowed 2–15).
    // 'CT_TIMEOUT_SECONDS' => 5,

    // How fast changed settings and access reach the backend vs. ChurchTools load; can only be lowered (default 300, allowed 30–300).
    // 'SETTINGS_CACHE_SECONDS' => 300,

    // How long the extension's module and category IDs are remembered; they hardly ever change (default 3600, allowed 300–86400).
    // 'KV_IDS_CACHE_SECONDS' => 3600,

    // Fewer ChurchTools calls for RADIUS reads vs. how fast a deleted person is locked out; can only be lowered (default 600, allowed 60–600).
    // 'PERSON_CACHE_SECONDS' => 600,

    // Work per web-cron call vs. the host's PHP time limit; can only be lowered (default 20, allowed 5–20).
    // 'CLEANUP_DEADLINE_SECONDS' => 20,

    // How often a web-cron call may start a cleanup; can only be raised (default 600, allowed 600–3600).
    // 'CLEANUP_COOLDOWN_SECONDS' => 600,
];

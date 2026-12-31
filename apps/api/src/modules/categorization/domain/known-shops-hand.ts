/**
 * BUD-14@main-flows: the hand-kept part of the directory of known shops — online services and chains that
 * name-suggestion-index lacks, spelled as statements print them (folded by `shopKey` when the index is built). It wins
 * over the generated file. `null` gives no category and stops a shorter name: app stores, marketplaces and
 * hypermarkets sell everything.
 */
export const HAND_SHOPS: readonly (readonly [key: string | null, names: readonly string[]])[] = [
  ["transport", ["uber", "bolt", "bolt eu", "uklon", "уклон"]],
  ["food-delivery", ["uber eats", "bolt food", "glovo", "glovoapp", "just eat", "deliveroo", "wolt"]],
  [
    "subscriptions",
    [
      ...["netflix", "spotify", "youtube premium", "youtubepremium", "disney plus", "disneyplus", "hbo max"],
      ...[
        "megogo",
        "sweet tv",
        "icloud",
        "google one",
        "chatgpt",
        "openai",
        "claude",
        "claude ai",
        "anthropic",
      ],
      ...["notion", "notion labs", "dropbox", "adobe", "microsoft 365", "audible", "playstation", "steam"],
      ...["steam purchase", "steamgames com"],
    ],
  ],
  [
    "travel",
    [
      "booking",
      "booking com",
      "airbnb",
      "ryanair",
      "wizz air",
      "wizzair",
      "renfe",
      "укрзалізниця",
      "ukrzaliznytsia",
    ],
  ],
  ["groceries", ["восторг", "vostorg"]],
  [
    "mobile",
    ["київстар", "kyivstar", "vodafone", "lifecell", "movistar", "orange", "orange espagne", "yoigo"],
  ],
  [
    null,
    [
      ...["apple com bill", "app store", "google play"],
      ...["auchan", "ashan", "ашан"],
      ...["amazon", "rozetka", "розетка", "prom", "prom ua", "olx", "aliexpress"],
    ],
  ],
];

/** Hand names that are ordinary words: only as the whole merchant name. */
export const HAND_EXACT: readonly string[] = [
  "bolt",
  "booking",
  "claude",
  "notion",
  "orange",
  "steam",
  "prom",
];

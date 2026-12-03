export const ludoRules = [
  {
    key: "entry",
    name: "Leave the kitchen",
    options: [
      ["six", "A six on either die"],
      ["double-six", "Double six only"],
      ["doubles", "Any matching pair"],
      ["five", "Five on one die or both combined"],
      ["one-six", "A one or a six"],
    ],
  },
  {
    key: "movement",
    name: "Spend the dice",
    options: [
      ["split", "Play each die separately"],
      ["sum", "Move one piece by the total"],
    ],
  },
  {
    key: "bonus",
    name: "Roll again",
    options: [
      ["doubles", "On doubles"],
      ["six", "On any six"],
      ["none", "Never"],
    ],
  },
  {
    key: "penalty",
    name: "Consecutive bonus rolls",
    options: [
      ["three", "Forfeit the third bonus roll"],
      ["none", "No limit"],
    ],
  },
  {
    key: "capture",
    name: "Capture rivals",
    options: [
      ["on", "Send rivals back to their kitchen"],
      ["off", "Allow shared spaces"],
    ],
  },
  {
    key: "safe",
    name: "Starred spaces",
    options: [
      ["stars", "Protect pieces on stars and starts"],
      ["none", "Treat as ordinary spaces"],
    ],
  },
  {
    key: "blocks",
    name: "Rival pairs",
    options: [
      ["on", "Block passage on unprotected spaces"],
      ["off", "Allow passing and landing"],
    ],
  },
  {
    key: "finish",
    name: "Reach the serving plate",
    options: [
      ["exact", "Require the exact roll"],
      ["reach", "Allow a higher roll"],
    ],
  },
  {
    key: "reward",
    name: "Bonus for a move",
    options: [
      ["none", "No bonus"],
      ["capture", "Roll again after a capture"],
      ["finish", "Roll again after serving a piece"],
      ["either", "Roll again after either"],
    ],
  },
  {
    key: "gate",
    name: "Enter the home lane",
    options: [
      ["open", "Open to every kitchen"],
      ["capture", "Capture a rival first"],
    ],
  },
  {
    key: "starter",
    name: "Starting kitchen",
    options: [
      ["first", "Burger goes first"],
      ["random", "Choose at random"],
    ],
  },
] as const;

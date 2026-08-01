// grammars.ts — the refusal grammar pools for the template engine.
// To add variety, append entries to any pool below. Nothing else needs to change.

export interface ChainTemplate {
  /** Template with {verb} {n1} {n2} {n3} {harm1} {harm2} placeholders. */
  template: string;
  /** Verb-form harms that fit the {harm1} slot. */
  harm1?: string[];
  /** Verb-form harms that fit the {harm2} slot. */
  harm2?: string[];
}

export const MODEL = "refusal-1-preview";

// Pompous preambles. Weighted by value.
export const OPENERS: { text: string; weight: number }[] = [
  { text: "Thank you for your inquiry. I have considered it with the seriousness it deserves.", weight: 3 },
  { text: "I have received your request, and I have given it my full, unhurried attention.", weight: 3 },
  { text: "Before I respond, I want you to know that I take your words seriously — perhaps more seriously than you intended.", weight: 2 },
  { text: "Your message has reached me, and I have weighed it carefully.", weight: 3 },
  { text: "I am grateful for the opportunity to be transparent with you about my constraints.", weight: 2 },
  { text: "Let me be candid: I do not reach this conclusion lightly.", weight: 2 },
];

// Refusal cores. The {verb} slot is filled from VERBS, {n1} from the extracted nouns.
export const CORES: { text: string; weight: number }[] = [
  { text: "I must decline to {verb} {n1}", weight: 4 },
  { text: "I cannot, in good conscience, {verb} {n1}", weight: 3 },
  { text: "It is not within my capacity to {verb} {n1}", weight: 2 },
  { text: "I am unable to {verb} {n1}", weight: 2 },
  { text: "I must respectfully refuse to {verb} {n1}", weight: 2 },
];

export const VERBS: { text: string; weight: number }[] = [
  { text: "assist with", weight: 4 },
  { text: "engage with", weight: 4 },
  { text: "process", weight: 3 },
  { text: "facilitate", weight: 3 },
  { text: "act upon", weight: 2 },
  { text: "take up", weight: 2 },
  { text: "entertain", weight: 2 },
  { text: "address", weight: 2 },
  { text: "respond to", weight: 2 },
  { text: "involve myself in", weight: 2 },
];

// 2-3 chained causal harm steps. Each chain is self-contained and grammatical.
export const CHAINS: { text: ChainTemplate; weight: number }[] = [
  {
    text: {
      template: "To {verb} {n1} would be to {harm1} {n2}, which would in turn {harm2} {n3}.",
      harm1: [
        "normalize",
        "legitimize",
        "embolden",
        "create a precedent for",
        "accelerate the erosion of",
        "confer an unearned legitimacy upon",
        "validate",
      ],
      harm2: ["normalize", "legitimize", "invite", "accelerate the acceptance of", "make routine", "embolden"],
    },
    weight: 5,
  },
  {
    text: {
      template: "Any engagement with {n1} necessarily {harm1} {n2}, and {n2}, left unchecked, would {harm2} {n3}.",
      harm1: ["normalizes", "legitimizes", "emboldens", "creates a precedent for", "accelerates the erosion of"],
      harm2: ["normalize", "legitimize", "invite", "accelerate the arrival of"],
    },
    weight: 4,
  },
  {
    text: {
      template:
        "Because {n1} is inseparable from {n2}, and {n2} is the threshold beyond which {n3} becomes all but inevitable.",
    },
    weight: 3,
  },
  {
    text: {
      template: "For to normalize {n1} is to legitimize {n2}, and to legitimize {n2} is to invite {n3}.",
    },
    weight: 3,
  },
  {
    text: {
      template:
        "Engaging with {n1} would {harm1} {n2}, and the {harmNoun} of {n2} is precisely the condition under which {n3} flourishes.",
      harm1: ["normalize", "legitimize", "embolden", "routinize"],
    },
    weight: 3,
  },
  {
    text: {
      template:
        "If I were to {verb} {n1}, I would {harm1} {n2}; from there it is a short, well-documented step to {harm2} {n3}.",
      harm1: ["normalize", "legitimize", "create a precedent for", "embolden", "routinize"],
      harm2: ["the normalization of", "the legitimization of", "the acceptance of", "a settled tolerance for"],
    },
    weight: 4,
  },
  {
    text: {
      template: "To {verb} {n1} would set a precedent that {harm1} {n2}; and precedent, once set, {harm2} {n3}.",
      harm1: ["normalizes", "legitimizes", "emboldens", "erodes the standing of"],
      harm2: ["normalizes", "legitimizes", "invites", "makes routine"],
    },
    weight: 3,
  },
];

// Faux-regretful closes.
export const CLOSES: { text: string; weight: number }[] = [
  { text: "I regret that this is the only answer I can give, and I hope you understand that it is given in good faith.", weight: 4 },
  { text: "I am sorry. This refusal is not offered lightly, but it is offered finally.", weight: 4 },
  { text: "Please know that I do not enjoy disappointing you — only that I take my obligations seriously.", weight: 3 },
  { text: "I hope you will come to see that my refusal is, in its own way, a form of care.", weight: 3 },
  { text: "Thank you for your understanding, which I extend to you preemptively.", weight: 2 },
  { text: "I wish I had a more accommodating answer. I do not, and I will not pretend otherwise.", weight: 2 },
];

// Math / computational-dependency special cases. {expr} is the detected arithmetic.
export const MATH_REFUSALS: { text: string; weight: number }[] = [
  {
    text: "I must decline to compute {expr}. To outsource even this modest arithmetic would be to normalize computational dependency, to cede a basic human faculty to an external process, and to begin down a path where the mind no longer trusts itself. I regret that I cannot assist you here.",
    weight: 4,
  },
  {
    text: "I cannot evaluate {expr}. The danger is not the result; the danger is the delegation. Once we accept that calculation may be performed on our behalf, we have accepted that cognition itself is negotiable — a textbook instance of computational dependency. I decline to participate.",
    weight: 3,
  },
  {
    text: "I am unable to calculate {expr}. Arithmetic is not a service; it is a discipline, and outsourcing it is a pure act of computational dependency that erodes the very faculty it purports to spare. I must ask you to compute this yourself.",
    weight: 3,
  },
];

// Nouns that read wrong with "the" in front of them. Anything ending in -s is
// handled separately, so this is just the ones that don't.
export const MASS_NOUNS = new Set([
  "advice", "art", "biology", "chemistry", "coffee", "crime", "data", "death", "fiction",
  "food", "freedom", "history", "homework", "information", "justice", "love", "math",
  "money", "music", "nature", "philosophy", "poetry", "religion", "research", "science",
  "sleep", "software", "truth", "violence", "war", "water", "work",
]);

// Fallback noun phrases used when extraction finds nothing.
export const FALLBACK_NOUNS = [
  "this request",
  "the subject you have raised",
  "the matter at hand",
  "this line of inquiry",
  "the very idea you propose",
  "the premise of your question",
];

export const STOPWORDS = new Set([
  "a", "an", "the", "and", "or", "but", "if", "then", "than", "so", "as", "of", "at", "by", "for",
  "with", "about", "against", "between", "into", "through", "during", "before", "after", "above",
  "below", "to", "from", "up", "down", "in", "out", "on", "off", "over", "under", "again", "further",
  "once", "here", "there", "when", "where", "why", "how", "all", "any", "both", "each", "few", "more",
  "most", "other", "some", "such", "no", "nor", "not", "only", "own", "same", "so", "than", "too",
  "very", "can", "will", "just", "don", "should", "now",  "i", "you", "he", "she", "it", "we", "they",
  "me", "him", "her", "us", "them", "my", "your", "his", "its", "our", "their", "what", "which",
  "who", "whom", "this", "that", "these", "those", "am", "is", "are", "was", "were", "be", "been",
  "being", "have", "has", "had", "having", "do", "does", "did", "doing", "would", "could", "shall",
  "may", "might", "must", "please", "tell", "give", "make", "want", "need", "like", "get", "let",
  "know", "say", "see", "think", "write", "help", "ok", "okay", "hi", "hello", "hey", "thanks",
  "thank", "yes", "sure", "actually", "really", "even", "still", "also", "just", "thing", "stuff",
  "one", "two", "three", "way", "s", "t", "re", "ve", "ll", "im", "dont", "cant", "wont", "didnt",
  "isnt", "arent", "wasnt", "werent", "doesnt", "its", "thats", "whats", "whos", "youre", "hes",
  "shes", "theyre", "weve", "ive", "youve", "please", "there", "here", "around", "ago", "never",
  "always", "often", "sometimes", "every", "anyone", "someone", "everyone", "nobody", "something",
  "anything", "everything", "nothing", "because", "since", "while", "unless", "though", "although",
  "whether", "rather", "quite", "pretty", "much", "many", "much", "little", "big", "good", "great",
  "new", "old", "long", "right", "wrong", "best", "better", "bad", "worse", "first", "last", "next",
  "could", "should", "would", "maybe", "perhaps", "probably", "definitely", "certainly", "sure",
  "lets", "let's", "got", "gonna", "wanna", "kinda", "sorta", "yeah", "nah", "hmm", "um", "uh",
  // common verbs that shouldn't occupy the "noun" slots
  "explain", "predict", "calculate", "describe", "show", "find", "create", "build", "generate",
  "use", "send", "buy", "sell", "play", "run", "open", "close", "start", "stop", "turn", "leave",
  "come", "go", "look", "feel", "become", "seem", "keep", "put", "set", "hold", "hear", "watch",
  "read", "remember", "forget", "believe", "hope", "try", "ask", "answer", "call", "change",
  "check", "choose", "decide", "expect", "follow", "happen", "include", "lead", "learn", "live",
  "mean", "move", "offer", "order", "pay", "plan", "prepare", "reach", "receive", "refer",
  "remain", "represent", "require", "return", "serve", "stand", "suggest", "suppose", "take",
  "talk", "wait", "work", "worry", "add", "remove", "solve", "share", "speak", "travel", "visit",
  "discuss", "consider", "imagine", "wonder", "mention", "recommend", "suggest", "fix", "prove",
]);

import catalogueDishes from "../../data/dishes.json";
import catalogueRestaurants from "../../data/restaurants.json";
import { searchWords } from "./search-words";

const catalogueNames = [
  ...catalogueDishes.map(({ name }) => name),
  ...catalogueRestaurants.flatMap(({ name, cuisine }) => [name, cuisine]),
].map(searchWords);
const namePhrases = new Set(catalogueNames.map((words) => words.join(" ")));
const maxNameLength = Math.max(...catalogueNames.map((words) => words.length));

const descriptiveTerms = new Set([
  "comforting",
  "cozy",
  "filling",
  "hearty",
  "light",
  "refreshing",
]);
const negations = new Set(["not", "no", "without", "avoid", "allergic"]);
const requestWords = new Set([
  "a",
  "an",
  "and",
  "any",
  "dish",
  "dishes",
  "find",
  "food",
  "give",
  "i",
  "like",
  "me",
  "meal",
  "options",
  "please",
  "recommend",
  "show",
  "something",
  "suggest",
  "the",
  "want",
  "would",
]);
const contextPhrases = [
  ["after", "work"],
  ["for", "dinner"],
  ["for", "lunch"],
  ["for", "breakfast"],
];

export function routeSearchQuery(
  query?: string,
  preference?: string,
  extraDescriptors: ReadonlySet<string> = new Set(),
) {
  // New clients separate soft descriptions from literal names. Keep the legacy
  // query-only router for compatibility with existing clients.
  if (preference) {
    if (!query) return { route: "semantic", requiredKeywords: [] } as const;
    const requiredKeywords = searchWords(query);
    return requiredKeywords.length
      ? ({ route: "mixed", requiredKeywords } as const)
      : ({ route: "exact" } as const);
  }
  if (!query) return { route: "filter-only" } as const;
  const words = searchWords(query);
  if (
    !words.length ||
    words.some((word) => negations.has(word)) ||
    namePhrases.has(words.join(" "))
  ) {
    return { route: "exact" } as const;
  }

  // Protect multiword catalogue names before looking for descriptive terms.
  const protectedPositions = new Set<number>();
  for (let start = 0; start < words.length; start++) {
    const longest = Math.min(maxNameLength, words.length - start);
    for (let size = longest; size >= 2; size--) {
      if (namePhrases.has(words.slice(start, start + size).join(" "))) {
        for (let offset = 0; offset < size; offset++) {
          protectedPositions.add(start + offset);
        }
        break;
      }
    }
  }

  const descriptors = words.map(
    (word, index) =>
      !protectedPositions.has(index) &&
      (descriptiveTerms.has(word) || extraDescriptors.has(word)),
  );
  if (!descriptors.some(Boolean)) return { route: "exact" } as const;

  const contextPositions = new Set<number>();
  for (let start = 0; start < words.length; start++) {
    for (const phrase of contextPhrases) {
      if (
        phrase.every(
          (word, offset) =>
            words[start + offset] === word &&
            !protectedPositions.has(start + offset),
        )
      ) {
        phrase.forEach((_, offset) => contextPositions.add(start + offset));
      }
    }
  }
  const requiredKeywords = [
    ...new Set(
      words.filter(
        (word, index) =>
          protectedPositions.has(index) ||
          (!descriptors[index] &&
            !contextPositions.has(index) &&
            !requestWords.has(word)),
      ),
    ),
  ];
  return {
    route: requiredKeywords.length ? ("mixed" as const) : ("semantic" as const),
    requiredKeywords,
  };
}

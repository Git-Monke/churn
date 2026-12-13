import type { IndexerContentType } from "@/api/types";
import { Badge } from "@/components/ui/badge";

const LABELS: Record<IndexerContentType, string> = {
  movies: "Movies",
  tv: "TV",
  anime: "Anime",
};

export function ContentTypes({ types }: { types: IndexerContentType[] }) {
  return types.map((type) => (
    <Badge key={type} variant="secondary">
      {LABELS[type]}
    </Badge>
  ));
}

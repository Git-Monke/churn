import { ConfiguredIndexers } from "@/features/indexers/ConfiguredIndexers";
import { IndexerCatalog } from "@/features/indexers/IndexerCatalog";

export function IndexersPage() {
  return (
    <div className="flex flex-col gap-6">
      <ConfiguredIndexers />
      <IndexerCatalog />
    </div>
  );
}

import { buildIndex, writeIndexArtifacts } from "../server/indexer.mjs";
import { getProfile } from "../server/config.mjs";

const profile = getProfile(process.argv[2]);
const index = await buildIndex(profile);
const paths = await writeIndexArtifacts(profile, index);
console.log(JSON.stringify({ profile: profile.id, status: index.status, summary: index.summary, ...paths }, null, 2));

import { DEFAULT_V2_API_URL } from "@daytona/sdk";

console.log(`default v2 api url: ${DEFAULT_V2_API_URL}`);
console.log(`DAYTONA_V2_API_URL env: ${process.env.DAYTONA_V2_API_URL ?? "(not set)"}`);
console.log(`DAYTONA_API_URL env: ${process.env.DAYTONA_API_URL ?? "(not set)"}`);

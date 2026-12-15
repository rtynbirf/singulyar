import { createApp } from "../../server/index.mjs";
const app = createApp({ bridgesConfig: [] });
const port = await app.listen(Number(process.env.PORT), "127.0.0.1");
console.log(JSON.stringify({ ready: true, port }));
process.on("SIGTERM", async () => { await app.close(); process.exit(0); });

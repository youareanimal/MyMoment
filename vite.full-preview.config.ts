import { existsSync } from "node:fs";
import { defineConfig, mergeConfig } from "vite";
import { fileURLToPath } from "node:url";
import production from "./vite.config";
import { realLibraryMiddleware, DB, PORT } from "./preview/real-library.mjs";
import { valTransparentMiddleware } from "./preview/val-transparent-middleware.mjs";

const hasLocalLibrary=existsSync(DB);
const root=fileURLToPath(new URL(".",import.meta.url));
export default defineConfig(env => mergeConfig(
  typeof production==="function" ? production(env) : production,
  defineConfig({
    server:{host:"127.0.0.1",port:PORT,strictPort:true,cors:false,fs:{strict:true,allow:[root]}},
    plugins:[{
      name:"mymoment-full-ui-read-only-library",
      enforce:"pre",
      apply:"serve",
      configureServer(server) {
        if (hasLocalLibrary && PORT === 43139) server.middlewares.use(valTransparentMiddleware);
        if (hasLocalLibrary) server.middlewares.use(realLibraryMiddleware);
      },
      transformIndexHtml:{order:"pre",handler(html) {
        return html.replace("<title>MyMoment</title>","<title>MyMoment Vault</title>")
          .replace('src="/ui/main.tsx"',hasLocalLibrary ? 'src="/preview/real-tauri.ts"' : 'src="/preview/mock-tauri.ts"');
      }},
      transform(code,id) {
        if(!hasLocalLibrary)return;
        const name=id.split("?")[0].replaceAll("\\","/");
        if(name.endsWith("/ui/model.ts")) {
          const url='"http://moment.localhost/" + kind + "/" + v.id + "?v=" + v.mtime';
          if(!code.includes(url))throw new Error("Preview media entry no longer matches.");
          return code.replace(url,'"/__real/" + kind + "/" + v.id + "?v=" + v.mtime');
        }
        if(name.endsWith("/ui/game-art.ts")) return code.replace('"__TAURI_INTERNALS__" in window','"__TAURI_INTERNALS__" in window && !("__mymomentPreview" in window)');
      }
    }]
  }),
));


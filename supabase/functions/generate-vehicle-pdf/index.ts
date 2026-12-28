import { serve } from "https://deno.land/std@0.192.0/http/server.ts";

serve((_req) => {
  return new Response("PDF backend is alive 🚀", {
    headers: { "Content-Type": "text/plain" },
  });
});

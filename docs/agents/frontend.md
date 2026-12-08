# Frontend

- Before writing HTML, CSS or client-side JavaScript, look the task up in Chrome's Modern Web Guidance with `npm run -s web:guidance -- search "<words>"`, then `retrieve <id>`. Never run the package through `npx`, which downloads the latest release and sends each query to Google.
- For a component shadcn lacks, read `node_modules/@ui-sdk/react/docs/llms.txt`.
- Support Safari 16.4, Chrome 111 and Firefox 128 and later (decision 91). Use Baseline Widely available features freely. Use Newly available features only as enhancements the page works without. Avoid features only one browser supports.
- For Next.js APIs, read the guides shipped with the installed version in `node_modules/next/dist/docs/`.

const fs = require("node:fs");
const path = require("node:path");

const checkpointPath = "checkpoint.txt";
const nukemNetApiUrl = "https://nukemnet.com/api/demos";
const demosDir = "demos";

if (!fs.existsSync(demosDir)) {
    fs.mkdirSync(demosDir);
}

function getCheckpoint() {
    if (fs.existsSync(checkpointPath)) {
        return parseInt(fs.readFileSync(checkpointPath, "utf8").trim());
    } else {
        return 0;
    }
}

async function getDemosSince(checkpoint) {

    let demos = [];

    const url = new URL(nukemNetApiUrl);
    const pageSize = 100;

    let finished = false;

    while (!finished) {

        url.searchParams.set("execId", "produke");
        url.searchParams.set("since", String(checkpoint));
        url.searchParams.set("limit", String(pageSize));

        const response = await fetch(url);

        if (!response.ok) {
            throw new Error(`NukemNet API returned HTTP ${response.status}`);
        }

        const json = await response.json();

        if (!json || !Array.isArray(json.items)) {
            throw new Error("NukemNet API returned an invalid demos array");
        }

        checkpoint = getLatestCheckpoint(json.items);
        demos = demos.concat(json.items);

        if (json.items.length < pageSize) {
            finished = true;
        }

    }

    return demos;

}

async function downloadDemos(demos) {

    try {

        for (const demo of demos) {
            const response = await fetch(demo.url);
            if (!response.ok) {
                throw new Error(`Failed to download ${demo.filename}: HTTP ${response.status}`);
            }
            fs.writeFileSync(`${demosDir}/${demo.filename}`, Buffer.from(await response.arrayBuffer()));
        }

    } catch (e) {
        console.error(e);
        return false;
    }

    return true;

}

function getLatestCheckpoint(demos) {
    return demos.reduce((latestCheckpoint, demo) => {
        if (demo.createdAt > latestCheckpoint) {
            latestCheckpoint = demo.createdAt;
        }
        return latestCheckpoint;
    }, 0);
}

function updateCheckpoint(checkpoint) {
    fs.writeFileSync(checkpointPath, `${checkpoint}`);
}

(async () => {

    process.stdout.write("getCheckpoint() // ");
    const checkpoint = getCheckpoint();
    console.log(checkpoint);

    process.stdout.write("getDemosSince() // ");
    const demos = await getDemosSince(checkpoint);
    console.log(demos.length);

    if (demos.length > 0) {

        process.stdout.write("downloadDemos() // ");
        const successDownloading = await downloadDemos(demos);
        console.log(successDownloading);
        if (!successDownloading) return;

        process.stdout.write("getLatestCheckpoint() // ");
        const latestCheckpoint = getLatestCheckpoint(demos);
        console.log(latestCheckpoint);

        process.stdout.write("updateCheckpoint() // ");
        updateCheckpoint(latestCheckpoint);
        console.log("ok");

    }

    // demo upload to archive repository is done at the workflow script at .github/workflows/sync-nukemnet-demos.yml

})();

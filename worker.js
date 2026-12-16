const fs = require("node:fs");

const checkpointPath = "checkpoint.txt";
const nukemNetApiUrl = "https://nukemnet.com/api/demos";

function getCheckpoint() {
    if (fs.existsSync(checkpointPath)) {
        return parseInt(fs.readFileSync(checkpointPath, "utf8").trim());
    } else {
        return 0;
    }
}

async function getDemosSince(checkpoint) {

    const url = new URL(nukemNetApiUrl);

    url.searchParams.set("execId", "produke");
    url.searchParams.set("since", String(checkpoint));
    //url.searchParams.set("limit", String(pageSize));

    const response = await fetch(url);

    if (!response.ok) {
        throw new Error(`NukemNet API returned HTTP ${response.status}`);
    }

    const json = await response.json();

    if (!json || !Array.isArray(json.items)) {
        throw new Error("NukemNet API returned an invalid demos array");
    }

    return json.items;

}

async function downloadDemos(demos) {
    return true;
}

function getLatestCheckpoint(demos) {
    return demos.reduce((latestCheckpoint, demo) => {
        if (!latestCheckpoint) latestCheckpoint = 0;
        if (demo.createdAt > latestCheckpoint) {
            latestCheckpoint = demo.createdAt;
        }
        return latestCheckpoint;
    }, null);
}

function updateCheckpoint(checkpoint) {
    fs.writeFileSync(checkpointPath, `${checkpoint}`);
}

(async () => {

    console.log("getCheckpoint()");
    const checkpoint = getCheckpoint();
    console.log("getCheckpoint()", checkpoint);

    console.log("getDemosSince()");
    const demos = await getDemosSince(checkpoint);
    console.log("getDemosSince()", demos.length);
    
    console.log("downloadDemos()");
    const success = await downloadDemos(demos);
    console.log("downloadDemos()", success);

    if (!success) return;

    console.log("getLatestCheckpoint()");
    const latestCheckpoint = getLatestCheckpoint(demos);
    console.log("getLatestCheckpoint()", latestCheckpoint);

    console.log("updateCheckpoint()");
    updateCheckpoint(latestCheckpoint);
    console.log("updateCheckpoint() // ok");

})();
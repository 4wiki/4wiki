// Loads the feature modules that register their own panel modals. Each module
// calls registerPanelModal for the editors it owns.
require("../../functions/serverConfig.js");
require("../../functions/robloxGame.js");
require("../../functions/user.js");
require("../../functions/contribs.js");
require("../../functions/heatmap/panel.js");
require("../../functions/tracker.js");
require("../../functions/eventTracker.js");
require("../../functions/watchers/talkWatch.js");
require("../../functions/watchers/deletionWatch.js");
require("../../integrations/twitter/twitterWatch.js");
require("../../integrations/speedrun/speedrun.js");
require("../../exclusive/utgwiki/cosmetic.js");
require("../../exclusive/doorswiki/uploadfile.js");
require("./serverModals.js");
require("../commands.js");

// renders the firewall in $MOCK_UCI with the image's own compiler
let fw4 = require('fw4');
let show = (msg) => warn(msg);

fw4.load(false);
print(render(`${getenv('FW4_DIR')}/templates/ruleset.uc`, { fw4, type, exists, length, include }));

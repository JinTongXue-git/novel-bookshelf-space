// 2026-12-21 前段定稿落地（Wong 口述修订，源稿《金丹遗府-前段大纲重排与设定补全》）：
// ①灵根/青云宗/沈晏家族层级/炼气打斗/炼丹线/落霞福地写入现有 7 条大设定对应段落
// （不新增散条目，保留锁定状态，锁定设定改动前留版本历史，旧矛盾口径一并改掉）；
// ②大纲前段换成两卷 24 章（第一卷《青崖少年》16 章、第二卷《落霞秘境》8 章），
// 后续八篇骨架（灭门起）保留；
// ③植物图鉴赤髓芝改火灵芝口径、法宝图鉴残塔改道器碎片口径（保留原图）；
// ④落霞秘境地图（已有空骨架）建 8 个地点，地点相片与相片底图在客户端素材里绑定；
// ⑤旧 19 章正文全部删除（连带批注/版本/阅读进度），地图章节进度/人物位置/连线/
// 三态变化残留一并清理，地图地点本身保留。
// 幂等：以 data.luoxiaFront20261221 标记，跑过不再重复、不覆盖之后的手改，
// 尤其删章只在首次执行，之后新写的章节不会被误删。
import { defineAction, z, type Ctx} from "@hatch/space-sdk";
import { asc, eq} from "drizzle-orm";
import * as schema from "./schema";

type EntityRow = typeof schema.entities.$inferSelect;

function parseData(raw: string): Record<string, unknown> {
try {
const v: unknown = JSON.parse(raw);
return v && typeof v === "object" &&!Array.isArray(v)? (v as Record<string, unknown>): {};
} catch { return {};}
}

/** 旧口径 → 新口径（全文替换，先长后短）。 */
const REPLACEMENTS: [string, string][] = [
["晏家有金丹中期坐镇、背后还有元婴初期的管辖宗门罩着",
"晏家背靠青云宗的人脉网、族中又出了新金丹、老祖虽老但人脉还在"],
["管辖青崖的宗门名与玄衡宗在新尺度下的层级定位待 Wong 拍板，写正文前先核对，不许把旧里制层级套回来。",
"管辖青崖的宗门定名青云宗（元婴初期坐镇、数位金丹大后期，辖境半径约30万公里，沈家在最外围，交易往中心靠）；玄衡宗暂作更远的上宗，前段只在公告里出现名字。"],
["管辖青崖的宗门与玄衡宗的新定位待拍板。",
"管辖青崖的宗门定名青云宗；玄衡宗暂作更远的上宗，前段只在公告出现。"],
["金丹大后期坐镇约 30 万公里（直径约 60 万）：青崖镇/沈家在管辖宗门辖境几乎边缘处，距宗门中心约 30 万公里。",
"青云宗辖境半径约 30 万公里（直径约 60 万，元婴初期坐镇、数位金丹大后期）：青崖镇/沈家在青云宗辖境几乎边缘处，距宗门中心约 30 万公里。"],
["沈家单条残缺只到炼气，族长筑基后期寿元 400 即天花板，族长一死家族即危机；晏家单条完整至金丹，是金丹家族的上限，金丹老祖寿元 1800 压几十代人，可随手清算沈家",
"沈家是筑基大后期家族：老祖筑基大后期、寿元已过大半，冲击金丹无望，全族心病是老祖坐化后守不守得住青崖山一阶灵脉；家传功法黄阶上品、完整到筑基后期。晏家是金丹初期家族：一位金丹初期老祖、数名筑基，府邸靠近青崖镇，镇上最大商行有晏家份子；对沈家是上位者对下位者，办事自然排在前面，无意的轻慢最伤人"],
["残塔碎片是法宝残件，品阶跌落但本质高，主角炼气能用是因为碎片沉睡，醒了他压不住。",
"小塔完整时是道器——第二层世界（大界域）大能的本命法宝之级，第一层世界只见得到它的碎片；碎片残存威能撑开落霞福地，本体留在福地核心，主角此行得的是剑谱残片，不是塔。"],
["道器（道宫，小神通载体）→神火以上只留名",
"道器（第二层世界大能的本命法宝之级，第一层只见碎片）→神火以上只留名"],
["残塔是塔道传承遗物，与他剑道冲突又互补",
"小塔碎片是塔道道器遗物，与主角剑道无缘，他只远远看过一眼"],
["秘境来源：上古遗迹、下界者剥落本源、洞天碎片，皆有来历不凭空刷宝。小秘境筑基层级周期开启，各势力按名额进入，禁制残阵机缘杀戮并存；出来接受盘查，杀人夺宝是潜规则但大势力会清算——秘境里杀人要算出去后谁找你。大秘境金丹层级算计层层嵌套，进之前各方已在布局。落霞小秘境机缘与残塔有关。秘境是资源再分配的修罗场，名额即权力，机缘与死亡率成正比；主角每次进秘境都要付代价，不能白捡。第六篇新秘境的标准写法：追兵发现新秘境，止损放弃追杀回去报信——对方不陪他玩。",
"秘境皆有来历，不凭空刷宝；落霞福地的来历见下段。秘境是资源再分配的修罗场：名额即权力，机缘与死亡率成正比，出来要算出去后谁找你；主角每次进秘境都要付代价，不能白捡。第六篇新秘境的标准写法：追兵发现新秘境，止损放弃追杀回去报信——对方不陪他玩。"],
["落霞小秘境机缘与残塔有关。", "落霞福地来历见下段。"],
["故事从 12 岁展开", "故事 12 岁起笔、16 岁真正展开"],
["靠残塔与穿越者见识小赢几次", "靠剑谱残片与穿越者见识小赢几次"],
["管辖宗门", "青云宗"],
];

function applyReplacements(body: string): string {
let out = body;
for (const [oldText, newText] of REPLACEMENTS) out = out.split(oldText).join(newText);
return out;
}

const HEADING = "前段定稿（2026-12-21）：";

const SETTING_SECTIONS: { match: (r: EntityRow) => boolean; section: string; tags: string}[] = [
{
match: (r) => r.title.includes("主角沈临渊") || r.category === "主角",
tags: "灵根 金火双灵根 炼丹 火灵芝 挪移符",
section: `${HEADING}资质与前段实况：沈临渊金、火双灵根，纯度中上（金七、火六），在沈家同辈排中上，有望冲击金丹、元婴基本无望——全族共识，他自己不认，觉得双灵根加胎穿是天选之子，灵根中上只是机缘没到。金配剑、火配炼丹占了属性便宜；悟性普通靠成年心智与勤奋补；实战心性是短板，想得多出手慢，正是同境打不过强者的根源之一。炼气打斗以近战肉搏为主：灵力附剑、赋形身法，剑光离体仅一尺且耗蓝大；主修家传功法黄阶上品完整到筑基后期，《青崖剑诀》黄阶中品残缺斗法招式，只有一柄下品法器剑。炼丹线：12岁跟队猎妖捡尸得储物袋，丹炉碎片里藏一阶丹药传承；12–16岁一阶下品丹师，炼丹经商存钱；16岁炼气七层后期妄想自炼筑基丹，火灵芝被晏大小姐强买，碎的是「机缘已到」的自我证明；转去坊市淘到残破二阶挪移符，是杀大小姐后逃命的唯一底牌，只能救一次。`,
},
{
match: (r) => r.title.startsWith("修炼体系"),
tags: "灵根 纯度 资质",
section: `${HEADING}灵根体系：这个世界灵气浓、战力上限高，灵根不稀罕——城镇凡人约四成有灵根（杂灵根约两成半、三灵根约一成、双灵根约半成、单/异极少），修仙家族后代约九成有灵根（杂约四成、三约三成、双约一成半、单/异约半成）。分杂（四、五）/三/双/单-异灵根，另有纯度：同是双灵根，纯度高者吸纳快、上限高。6岁测灵，测灵石一照便知，瞒不住改不了。灵根只管吸纳速度、能修到的上限倾向、适合的功法属性，不管战力——战力看功法、法器、实战经验和脑子。资质三条轴：灵根（上限）、悟性（学东西快慢）、心性实战（敢不敢打、会不会打），三条都顶尖才叫天才。对照组：族兄沈临山金、土双灵根纯度更高，境界一直压主角一头；妹妹沈小满木、水双灵根纯度极高，是全家真正的希望；晏清漪单水灵根纯度上佳、境界比主角高，但娇养长大实战极差，是「同境弱者」典型，主角能跟她打得有来有回不违背铁律。`,
},
{
match: (r) => r.title.startsWith("世界尺度与距离"),
tags: "青云宗 飞舟",
section: `${HEADING}青云宗辖境：青云宗是这一片天的主宗，元婴初期坐镇、数位金丹大后期，辖境半径约30万公里；沈家在最外围，日常打交道的是青崖镇传讯堂、外围驻地执事与巡查，见不到宗门本山。做交易、卖灵药、买丹药方向都往辖境中心靠：青崖镇→青石坊市→更大的城镇，越往里越繁华、价钱越好、也越轮不到沈家说话。辖境里出了秘境、矿脉这类机缘，青云宗要接管分润——规矩也是脸面；落霞福地在山林深处，青云宗在青崖镇设飞舟点，花灵石搭飞舟前往，门费加船费先把穷散修筛掉一层。玄衡宗暂作更远的上宗，前段只在公告里出现名字，主角连它在哪都不知道。`,
},
{
match: (r) => r.title.startsWith("势力与宗门"),
tags: "青云宗 沈家 晏家",
section: `${HEADING}前段势力落点：沈家=筑基大后期家族，老祖寿元过半、守一阶灵脉之忧，靠灵药园与行商过活，有点家底也就到这一步。晏家=金丹初期家族，一位金丹初期老祖坐镇，府邸靠近青崖镇；对沈家不是仇敌，是上位者对下位者——平时客客气气，办事自然排在前面，连鄙视都不用故意。青云宗=这一片的主宗，元婴初期坐镇、数位金丹大后期、辖境半径约30万公里，沈家在最外围；对附属家族日常不干预，只管纳贡、名分与大事征调，出了秘境矿脉则接管分润。玄衡宗暂作更远的上宗，只在公告出现。主角约280岁金丹初期报不了仇，靠的不是境界碾压：晏家背靠青云宗的人脉网、族中又出了新金丹、老祖虽老但人脉还在——这份憋屈是核心。`,
},
{
match: (r) => r.title.startsWith("品阶与器物"),
tags: "道器 火灵芝 剑谱",
section: `${HEADING}前段器物落点：法宝天梯凡器→法器→灵器→法宝→灵宝→道器，道器是第二层世界才配有的等级——落霞福地的小塔完整时就是道器，是第二层世界大能的本命法宝，主人交战时被打碎，一块碎片落到第一层世界。剑谱残片残缺地阶中品、补全可达天阶上品，已超过第一层世界天阶下品的功法天花板，因为它本就不是这个世界的东西；主角一无所知，只觉得跟自己的剑诀很合。主角家传功法黄阶上品完整到筑基后期，《青崖剑诀》黄阶中品残缺，只有一柄下品法器剑；炼气期灵力附剑、赋形身法为主，剑光离体仅一尺且耗蓝大，打斗以近战肉搏为主。火灵芝（赤髓芝）是炼筑基丹的重要辅材之一；筑基丹二品顶格，主角一阶下品丹师妄想自炼，差了十万八千里。残破二阶挪移符：一次性，随机挪移数十里、方向不可控、激发抽干大半灵力。`,
},
{
match: (r) => r.title.startsWith("地理"),
tags: "落霞福地 道器 剑谱石壁",
section: `${HEADING}落霞福地（落霞秘境）：来历（作者视角，主角不知道）——第二层世界（大界域）一位大能与人交战，他的本命小塔完整时是道器，被打碎后一块碎片崩飞，在空间乱流里飘行时卷上了别的东西，其中一份地阶中品残破剑谱，最后一起落入第一层世界；碎片残存威能撑开一方小空间化作福地，在主角这一代才刚刚显现，没人提前知道里面有什么，青云宗也是刚发现刚接管。剑谱残缺地阶中品、补全天阶上品，超第一层天阶下品天花板，因非本界之物，主角不知。进入限制：洞天壁薄，金丹及以上进入会引发崩溃；筑基是主力、炼气是炮灰，搏的是结丹机缘。青云宗接管公开共享：辖境内家族、城镇小势力、散修交门费登记名册都能进，普通所得自取，上层货被宗门抽一层；青崖镇有飞舟前往。内部生态：没有战场遗迹、没有遗迹宫殿，就是正常地貌——药坡、妖兽林、峡谷、石壁、地下河，灵气比外界浓，草木妖兽自然生长；原生妖兽与进来的人同阶，但肉身极其强悍，同阶修士单挑多半吃亏。探索方式：没人知道机缘在哪，众人随机探索各走各的；主角与晏大小姐只是刚好都探索到剑谱石壁才撞上，青云宗弟子在小塔碎片本体处打得声势浩大、吸走大多数注意力，主角这边的打斗被盖住——机缘靠撞，不靠抢全场。`,
},
{
match: (r) => r.title.startsWith("信息与传闻"),
tags: "落霞通告 飞舟",
section: `${HEADING}前段信息落点：落霞福地这一代才显现，青云宗刚发现刚接管，通告经传讯堂贴到青崖——主角看世界的窗口还是公告墙。秘境规矩（门费、登记、上层货抽成、禁金丹入内）借飞舟上闲谈讲清，不靠旁白。福地里没人有地图、没人知道机缘在哪，随机探索是信息差的来源：主角撞上剑谱石壁是运气，青云宗弟子那边的声势替他遮了耳目；杀人之后一时没人察觉，也因为注意力都被小塔碎片那边吸走。`,
},
];

const VOL1_BODY = `12岁起笔、16岁真正展开。先把家族感情、变强步骤、其他角色立住，杀大小姐和灭门才有分量。境界线：炼气四层→七层后期。节奏原则：每一章要么立感情、要么涨本事、要么埋伏笔，不赶路。

1. 公告墙：传讯堂公告墙前立人设——表面懂事，内心「老子的机缘就快要到了」；族内行商名额之争的消息传来。
2. 沈家的饭桌：父母、小妹、族兄一一出场；测灵旧事带出灵根设定和他的中上资质；老祖寿元是全家不说出口的心病。温情章，灭门的刀先埋在这里。
3. 争名额：跟同辈争去青石坊市行商的名额，靠脑子赢了个弱者，对上族兄沈临山明显差一截——位置感立住。
4. 灵马商队：跟着家族小队押货去青石坊市，路上遇妖兽，第一次实战：近战肉搏、灵力附剑、打完腿软。变强步骤一：见血。
5. 青石坊市：卖货、学价钱、看散修讨生活；坊市里晏家商行的排场一闪而过，上位者的世界露个角。
6. 捡尸：跟队猎妖，捡到散修尸体与储物袋；分赃时他藏下丹炉碎片，回家发现碎片里的一阶丹药传承。机缘一号到手，他膨胀一分。
7. 炼丹：偷偷炼丹，炸炉、失败、被母亲撞见又替他遮掩；小妹当他的试药小白鼠（回气散甜的）。温情 + 变强步骤二：手艺。
8. 一年：时间跳一年。炼气六层，剑诀前两式练顺，跟族兄切磋还是输，但输得比去年慢了。存钱罐渐满。
9. 族内小比（上）：小比开场，他干净利落赢了个同境弱者——全书前期少有的真爽点，喂膨胀。
10. 族内小比（下）：决赛对族兄，难解难分，差半招拿第二。奖品丹药助他从炼气六层后期冲上七层。差一口气的母题第一次完整演示。
11. 丹药生意：靠一阶丹药和行商存下第一笔像样的钱；商行老掌柜、猎妖散修等配角立住，坊市人脉成形。
12. 火灵芝的消息：老祖指点他筑基的门道，他生出自己炼筑基丹的妄想；打听到青崖镇商行有一株火灵芝，算好钱，志在必得。
13. 强买：青崖镇卖灵药，撞上晏家大小姐。主角先到、钱已备好，商行却先紧着晏家；大小姐无意的轻慢比明抢更伤人。火灵芝被强买走，他把这笔账记在心里——杀心伏笔。
14. 淘符：没买到火灵芝，转去坊市散摊，认出残破二阶挪移符，花大半积蓄买下。逃命伏笔埋好，他自己只当是「机缘补偿」。
15. 落霞通告：传讯堂贴出落霞秘境通告，青云宗接管、公开进入。家族会议争去不去：老祖拍板去搏一搏，父母不舍，小妹拉着他约定回来。
16. 飞舟：搭青云宗飞舟去秘境，船上再遇大小姐与护道仆人陆九章；秘境规矩（门费、抽成、禁金丹）借船上闲谈讲清。各方角色登场。`;

const VOL2_BODY = `16岁入落霞福地。众人随机探索，机缘靠撞：主角与大小姐撞上剑谱石壁，青云宗弟子在小塔碎片本体处打得声势更响、吸走注意力。杀大小姐是他一生唯一一次「赢」，赢的是面子，代价是灭门因果。

17. 入洞天：进秘境，各队分散。地貌展开（见秘境地图）：落霞峡、药坡、妖兽林、福地峡谷。他先苟，摸地形。
18. 药坡夺药：外围药坡遇散修夺药，他靠算计和残符的威慑（没舍得用）保住所得，也第一次见秘境里死人——规矩是纸，命是自己的。
19. 石壁：随机探索到一面剑痕石壁，残破剑谱的气息若有若无；远处福地深处传来惊天动地的打斗声——青云宗弟子找到小塔碎片了，大队人马往那边涌。他这边反而清净，直到大小姐那一队也摸到了石壁。冤家路窄。
20. 鹬蚌：大小姐队与另一队散修为剑谱开打，陆九章被对方高手缠住；主角躲在暗处算账：等他们打完，剑谱归谁都轮不到他——除非偷。远处小塔碎片那边的声势一浪高过一浪，没人往这边看。
21. 浑水摸鱼：他摸过去偷走剑诀残片，残片与他的剑诀隐隐共鸣；刚得手，大小姐那边处理完对手，赶了过来。
22. 有来有回：陆九章被缠脱不开身，大小姐亲自跟他打。她境界高、法器好，但实战差；他近战贴身、怪角度出剑，打得有来有回，她节节败退——他第一次压住「上位者」。
23. 真心放行：陆九章付出代价击败对手赶来，主角挟持大小姐。陆九章真心谈条件：残片归你、路让开、晏家不追究。条件是真的，退路是真的——他偏偏既要机缘、又要面子。
24. 以为赢了：他当面杀了大小姐，激发残破挪移符，在陆九章眼皮底下消失。挪移到秘境边缘，灵力抽干，靠着树喘气，心里想：老子的机缘，到了。——他不知道传讯堂的公告已经在路上了。

第25章起进入第三篇《灭门》：归途无家、悬赏、反钓鱼、逃亡。章数不锁死，写的时候按故事走，拆合都行。`;

const LUOXIA_FEATURES = [
{ material: "luoxia-camp", name: "青云宗营地飞舟坪", x: 520, y: 470, scale: 1.25, faction: "青云宗",
note: "洞天之外：青云宗接管营地，交门费、登记名册、上层货抽一层；飞舟从青崖镇到这里。"},
{ material: "luoxia-gorge", name: "落霞峡入口", x: 430, y: 1520, scale: 1.3, faction: "",
note: "福地西口，入洞天必经之路；金丹及以上入内洞天崩溃，筑基主力、炼气炮灰。"},
{ material: "luoxia-herb", name: "外围药坡", x: 1250, y: 850, scale: 1.2, faction: "",
note: "福地外围药坡，灵药自然生长；主角在此夺药保所得，第一次见秘境里死人。"},
{ material: "luoxia-beastforest", name: "妖兽林", x: 1150, y: 2300, scale: 1.25, faction: "",
note: "原生妖兽盘踞：与进来的人同阶，但肉身极其强悍，同阶修士单挑多半吃亏。"},
{ material: "luoxia-swordwall", name: "剑谱石壁", x: 1980, y: 1180, scale: 1.3, faction: "",
note: "主角与晏大小姐随机探索撞上之处：残破剑谱（残缺地阶中品、补全天阶上品）气息若有若无，他浑水摸鱼偷走残片。"},
{ material: "luoxia-tower", name: "小塔碎片·福地核心", x: 2780, y: 1400, scale: 1.4, faction: "青云宗弟子争夺",
note: "道器小塔碎片本体，福地由它残存威能撑开；青云宗弟子在此打斗，声势最响，吸走大多数注意力。"},
{ material: "luoxia-fruitcliff", name: "凝丹果崖", x: 3480, y: 680, scale: 1.2, faction: "",
note: "崖上结凝丹果，筑基修士搏结丹机缘的争夺点。"},
{ material: "luoxia-river", name: "地下河", x: 3250, y: 2400, scale: 1.2, faction: "",
note: "福地南边地下河出口；主角杀大小姐后激发残破挪移符，逃生方向在此。"},
];

async function luoxiaHandler(ctx: Ctx, bookId: number) {
const db = ctx.db<typeof schema>();
const bookRows = await db.select().from(schema.books).where(eq(schema.books.id, bookId)).limit(1);
if (!bookRows[0]) throw new Error("这本书不存在");
const rows = await db.select().from(schema.entities)
.where(eq(schema.entities.bookId, bookId)).orderBy(asc(schema.entities.id));
const alreadyDone = rows.some((r) => parseData(r.data).luoxiaFront20261221 === true);
const now = new Date();
const settingsUpdated: string[] = [];

{
// ① 7 条大设定：旧口径替换 + 前段定稿段落（保留锁定状态，锁定留版本历史）。
// 不受 alreadyDone 挡：段落缺失就补写，已有标题不重复、不覆盖手改。
for (const spec of SETTING_SECTIONS) {
const setting = rows.find((r) => r.kind === "setting" && spec.match(r));
if (!setting) continue;
const data = parseData(setting.data);
let body = applyReplacements(setting.body);
if (!body.includes(HEADING)) body = `${body}\n\n${spec.section}`;
const history = Array.isArray(data.history)? data.history: [];
if (setting.status === "已锁定" && body!== setting.body) {
history.push({ at: now.toISOString(), title: setting.title, body: setting.body});
}
const tags = [...new Set(`${setting.tags} ${spec.tags}`.split(/\s+/).filter(Boolean))].join(" ");
if (body !== setting.body || tags !== setting.tags) {
await db.update(schema.entities).set({
body, tags, updatedAt: now,
data: JSON.stringify({...data, luoxiaFront20261221: true, history: history.slice(-20)}),
}).where(eq(schema.entities.id, setting.id));
settingsUpdated.push(setting.title);
}
}
}
if (!alreadyDone) {
// ② 大纲：删旧第一/第二篇，插入两卷 24 章，保留灭门起后续骨架并改旧口径
const outlines = rows.filter((r) => r.kind === "outline");
for (const r of outlines) {
if (r.title.startsWith("第一篇") || r.title.startsWith("第二篇")) {
await db.delete(schema.entities).where(eq(schema.entities.id, r.id));
}
}
const general = outlines.find((r) => r.title.startsWith("总纲"));
if (general) {
let body = applyReplacements(general.body);
if (!body.includes("两卷24章")) {
body = `${body}\n\n前段两卷24章：第一卷《青崖少年》16章（12–16岁，公告墙→飞舟，家族温情与变强步骤立住），第二卷《落霞秘境》8章（16岁入福地，随机探索撞上剑谱石壁，杀大小姐赢面子）；第25章起第三篇《灭门》。`;
}
await db.update(schema.entities).set({
body, sortOrder: 0, updatedAt: now,
data: JSON.stringify({...parseData(general.data), luoxiaFront20261221: true}),
}).where(eq(schema.entities.id, general.id));
}
if (!outlines.some((r) => r.title.startsWith("第一卷《青崖少年》"))) {
await db.insert(schema.entities).values({
bookId, kind: "outline", title: "第一卷《青崖少年》16章 · 12–16岁", category: "卷纲",
status: "未写", body: VOL1_BODY, tags: "前段定稿 两卷24章", sortOrder: 1,
data: JSON.stringify({ luoxiaFront20261221: true, hook: "反差卖点 + 家族温情 + 变强步骤", cliff: "飞舟入秘境，大小姐同船"}),
});
}
if (!outlines.some((r) => r.title.startsWith("第二卷《落霞秘境》"))) {
await db.insert(schema.entities).values({
bookId, kind: "outline", title: "第二卷《落霞秘境》8章 · 16岁", category: "卷纲",
status: "未写", body: VOL2_BODY, tags: "前段定稿 两卷24章", sortOrder: 2,
data: JSON.stringify({ luoxiaFront20261221: true, hook: "唯一一次赢 + 剑谱残片到手", cliff: "以为赢了，公告已在路上"}),
});
}
const laterOrder: Record<string, number> = {
"第三篇": 3, "第四篇": 4, "第五篇": 5, "第六篇": 6, "第七篇": 7, "第八篇": 8,
};
for (const r of outlines) {
const key = Object.keys(laterOrder).find((k) => r.title.startsWith(k));
if (!key) continue;
await db.update(schema.entities).set({
body: applyReplacements(r.body), sortOrder: laterOrder[key]?? r.sortOrder, updatedAt: now,
}).where(eq(schema.entities.id, r.id));
}

// ③ 图鉴：赤髓芝→火灵芝口径、残塔→道器碎片口径（保留原图 imageKey 不动）
const herb = rows.find((r) => r.id === 161 && r.kind === "plant_atlas")
?? rows.find((r) => r.kind === "plant_atlas" && r.title.includes("赤髓芝"));
if (herb) {
await db.update(schema.entities).set({
title: "赤髓芝（火灵芝）",
body: "火灵芝是炼筑基丹的重要辅材之一，赤红如髓、百年火候。沈临渊16岁炼气七层后期，妄想自己炼筑基丹，备好钱先到青崖镇商行，却被晏清漪强买走——商行先紧着晏家，大小姐无意的轻慢比明抢更伤人。碎的不只是一味药，是他「机缘已到」的自我证明；这笔账记在心里，是杀心伏笔的第一环。采时须连根下玉刀，断根药性散大半。",
tags: [...new Set(`${herb.tags} 火灵芝 筑基丹辅材 强买`.split(/\s+/).filter(Boolean))].join(" "),
updatedAt: now,
data: JSON.stringify({
...parseData(herb.data), luoxiaFront20261221: true,
grade: "筑基丹重要辅材 · 百年火候",
origin: "青崖镇商行一株，被晏清漪强买",
holder: "晏家（强买所得）",
chapter: "第一卷第12–13章（火灵芝的消息/强买）",
}),
}).where(eq(schema.entities.id, herb.id));
}
const tower = rows.find((r) => r.id === 92 && r.kind === "artifact_atlas")
?? rows.find((r) => r.kind === "artifact_atlas" && r.title.includes("残塔"));
if (tower) {
await db.update(schema.entities).set({
title: "小塔碎片·道器残片",
body: "完整时是道器——第二层世界（大界域）大能的本命法宝，法宝天梯凡器→法器→灵器→法宝→灵宝→道器，道器是第二层世界才配有的等级。主人与人交战时被打碎，一块碎片崩飞，在空间乱流飘行时卷上地阶中品残破剑谱等物，落入第一层世界；残存威能撑开落霞福地，福地在主角这一代才刚刚显现。碎片本体留在福地核心，青云宗弟子探索到它、打得声势浩大；主角此行得的是剑谱残片，不是塔——他只远远看过一眼。",
tags: [...new Set(`${tower.tags} 道器 小塔碎片 落霞福地`.split(/\s+/).filter(Boolean))].join(" "),
updatedAt: now,
data: JSON.stringify({
...parseData(tower.data), luoxiaFront20261221: true,
grade: "道器碎片（完整时道器）",
origin: "第二层世界大能本命法宝，主人交战被打碎，碎片飘行卷上剑谱落入第一层世界",
holder: "留在落霞福地核心（青云宗弟子争夺）",
chapter: "第二卷《落霞秘境》",
}),
}).where(eq(schema.entities.id, tower.id));
}
}

// ④ 落霞秘境地图 8 个地点（已有同素材地点不重复建、不挪用户拖过的位置）
const bookMaps = await db.select().from(schema.maps)
.where(eq(schema.maps.bookId, bookId)).orderBy(asc(schema.maps.id));
let luoxiaMap = bookMaps.find((m) => m.id === 2)
?? bookMaps.find((m) => m.kind === "secret" && m.name.includes("落霞"))
?? bookMaps.find((m) => m.kind === "secret");
if (!luoxiaMap) {
const [created] = await db.insert(schema.maps).values({
bookId, name: "落霞秘境", kind: "secret",
description: "落霞福地：道器小塔碎片撑开的小空间，这一代才显现；青云宗接管公开共享，金丹以下可入。",
}).returning();
if (!created) throw new Error("落霞秘境地图创建失败");
luoxiaMap = created;
}
if (!luoxiaMap.description.includes("道器")) {
await db.update(schema.maps).set({
description: "落霞福地：道器小塔碎片撑开的小空间，这一代才显现；青云宗接管公开共享，金丹以下可入，众人随机探索。",
}).where(eq(schema.maps.id, luoxiaMap.id));
}
const existingFeatures = await db.select().from(schema.mapFeatures)
.where(eq(schema.mapFeatures.mapId, luoxiaMap.id));
let featuresAdded = 0;
for (const [i, f] of LUOXIA_FEATURES.entries()) {
if (existingFeatures.some((e) => e.material === f.material)) continue;
await db.insert(schema.mapFeatures).values({
mapId: luoxiaMap.id, material: f.material, name: f.name, x: f.x, y: f.y,
scale: f.scale, flip: 0, state: "lit", chapter: 1, faction: f.faction,
note: f.note, zOrder: 10 + i,
});
featuresAdded += 1;
}
const featureCount = existingFeatures.length + featuresAdded;

// ⑤ 删旧正文与地图章节残留（只在首次执行；之后新写的章节绝不误删）
let chaptersDeleted = 0, annotationsDeleted = 0, versionsDeleted = 0, progressDeleted = 0;
let mapChaptersDeleted = 0, pointsDeleted = 0, linksDeleted = 0, stateChangesDeleted = 0;
if (!alreadyDone) {
const chapterIds = new Set(rows.filter((r) => r.kind === "chapter").map((r) => r.id));
for (const r of rows) {
if (r.kind === "chapter") {
await db.delete(schema.entities).where(eq(schema.entities.id, r.id));
chaptersDeleted += 1;
} else if (r.kind === "annotation" && chapterIds.has(Number(parseData(r.data).chapterId))) {
await db.delete(schema.entities).where(eq(schema.entities.id, r.id));
annotationsDeleted += 1;
} else if (r.kind === "chapter_version" && chapterIds.has(Number(parseData(r.data).chapterId))) {
await db.delete(schema.entities).where(eq(schema.entities.id, r.id));
versionsDeleted += 1;
} else if (r.kind === "progress") {
await db.delete(schema.entities).where(eq(schema.entities.id, r.id));
progressDeleted += 1;
}
}
// 地图章节进度与小说章数绑定：正文清零后，全部地图的章节/人物位置/连线/三态变化
// 都是指向旧章的残留，一并清；地点本身与快照保留。
const mapIds = new Set((await db.select().from(schema.maps)
.where(eq(schema.maps.bookId, bookId))).map((m) => m.id));
for (const mid of mapIds) {
const mc = await db.select().from(schema.mapChapters).where(eq(schema.mapChapters.mapId, mid));
mapChaptersDeleted += mc.length;
await db.delete(schema.mapChapters).where(eq(schema.mapChapters.mapId, mid));
const pts = await db.select().from(schema.chapterPoints).where(eq(schema.chapterPoints.mapId, mid));
pointsDeleted += pts.length;
await db.delete(schema.chapterPoints).where(eq(schema.chapterPoints.mapId, mid));
const links = await db.select().from(schema.chapterLinks).where(eq(schema.chapterLinks.mapId, mid));
linksDeleted += links.length;
await db.delete(schema.chapterLinks).where(eq(schema.chapterLinks.mapId, mid));
const changes = await db.select().from(schema.featureStateChanges)
.where(eq(schema.featureStateChanges.mapId, mid));
stateChangesDeleted += changes.length;
await db.delete(schema.featureStateChanges).where(eq(schema.featureStateChanges.mapId, mid));
}
}

const after = await db.select().from(schema.entities).where(eq(schema.entities.bookId, bookId));
const chaptersAfter = after.filter((r) => r.kind === "chapter");
const wordCountAfter = chaptersAfter.reduce((sum, r) => {
const d = parseData(r.data);
return sum + (typeof d.wordCount === "number"? d.wordCount
: typeof d.content === "string"? d.content.length: 0);
}, 0);

ctx.invalidateQueries();
return {
alreadyDone, settingsUpdated,
mapId: luoxiaMap.id, featuresAdded, featureCount,
chaptersDeleted, annotationsDeleted, versionsDeleted, progressDeleted,
mapChaptersDeleted, pointsDeleted, linksDeleted, stateChangesDeleted,
chapterCountAfter: chaptersAfter.length, wordCountAfter,
};
}

export const luoxiaActions = {
applyLuoxiaFrontRevision: defineAction({
description: "前段定稿落地（2026-12-21 Wong 修订，幂等跑过不重复）：灵根体系/青云宗/沈家筑基大后期/晏家金丹初期/炼气打斗/炼丹线/落霞福地（道器小塔碎片、剑谱地阶中品、随机探索）写入现有7条大设定并改掉旧矛盾口径；大纲前段换两卷24章（青崖少年16章+落霞秘境8章，灭门起骨架保留）；赤髓芝改火灵芝（筑基丹辅材）、残塔改道器碎片口径（保留原图）；落霞秘境地图建8个地点（营地飞舟坪/落霞峡/药坡/妖兽林/剑谱石壁/小塔碎片核心/凝丹果崖/地下河）；旧正文全部删除连带批注版本阅读进度，地图章节/人物位置/连线/三态残留清理（地点保留）。删章只在首次执行。",
request: z.object({ bookId: z.number().int().positive().default(1)}),
response: z.object({
alreadyDone: z.boolean(), settingsUpdated: z.array(z.string()),
mapId: z.number(), featuresAdded: z.number(), featureCount: z.number(),
chaptersDeleted: z.number(), annotationsDeleted: z.number(),
versionsDeleted: z.number(), progressDeleted: z.number(),
mapChaptersDeleted: z.number(), pointsDeleted: z.number(),
linksDeleted: z.number(), stateChangesDeleted: z.number(),
chapterCountAfter: z.number(), wordCountAfter: z.number(),
}),
async handler(ctx, args) {
return luoxiaHandler(ctx, args.bookId);
},
}),
};

// Word lists that tell a model name ("Fiveray", "Xtalk", "Tiny") from words any product can carry
// ("wireless", "magnetic") and from chat filler ("shop ơi cho em hỏi").
const list = text => text.trim().split(/\s+/);

// Common English words in product names: they describe, they never identify a model.
const GENERIC = new Set(list(`
for with the and of or on in to by from new version edition limited standard official series type
micro led mount camera cameras light lights lighting lens lenses rgb rgbw rgbww rgbwwl video usb full frame af filter
filters adapter adaptor hdmi sdi monitor combo color colour mm magnetic cage livestream live stream streaming streamer
streamers quick softbox soft box selfie gimbal gimbals arm inch inches android ios wireless battery batteries ghz khz xlr
studio case release head heads lightning grip microphone microphones mic mics clip cardioid supercardioid shoe tube tubes
handle condenser cold hot remote stop stops hd uhd fhd qhd podcast podcasting plate cable jack webcam order pre power stand
stands ball auto automatic clamp cob professional bluetooth blutooth phone phones smartphone smartphones mobile focus cine
cinema dual shotgun carbon anamorphic system monopod aluminum aluminium alumium rear front flash universal bag dslr ptz ptzr
prime fiber base dynamic control controller contrlr ring bracket online laptop latop multi pc zoom macro square trs trrs
touchscreen touch screen extension lantern latern holder ballhead mixer audio spectrum night parabolic lithium ion octagonal
handheld slider variable spot spotlight drop mirrorless vlog vlogging all fill stick suction gaming gamming game interface
rechargeable chargeable charging charger portable metal switcher switchers double triple single quad neutral density super
screw screws small mounting support motorized lightweight foldable folding fold card broadcast uhf vhf section panel
converter wooden wood side bright stereo intercom attachment locating ips lcd oled capture hood reflector male female headset
headphone headphones umbrella temperature fresnel protector protective protection articulating deep smart lock handgrip app
tilt rail rails low high profile production signal monitoring strap open photography photo powered shock nits silicon silicone
matte dome teleprompter prompter expansion projection projector hdr half transmitter transsmister receiver entry autofocus
manual stabilizer stabilizing swivel carry lavalier lapel desktop desk backpack wide angle diffusion diffuser soundcard sound
gb retro speed booster package qr vertical grid pack capsule windshield suspension computer plug setup recording record
accessories accessory out actioncam trigger pov neck design pole round teleconverter ssd tool tools guitar station speaker
speakers boost fog haze hand functional multifunctional carrying axis electric level cleaning fluid pcie through format
height straight trolley follow two three four windows mac servo adjustable eggcrate transmission compact concave solution
wifi wi fi sd tf cool alloy hiking strip slim hardshell fits screwdrivers wrenches overhead talk basic shoulder rosette cheese
barndoor barn door doors chest rotatable rotating hard sensor organizer aperture size tablet tablets degree baseplate split
rackmount distribution amplifier scaling encoder fan performance tone weight motor hub key style duplex conference
conferencing bowl mix input output sunlight readable wav creator mute button polishing lamp field slots class brightness pull
cross splitter optic optical fibre extender event underwater diving waterproof polarizer clear equipment wired console dolly
extendable collar docking business holding friction leveling mirror machine individual cart twin ethernet tripod tripods bike
motorcycle handlebar drive supply movie memory divider space inlaid anti heavy duty digital shadow duster enhanced safety
upgrade dedicated push gear panhead shooting daylight softer extend port detachable function rack superior mono makeup
fabric volume dial scissor fast vertical bicolor bi mounted built digital analog wide telephoto tele fisheye portrait
landscape indoor outdoor travel flight carry wheel wheels shell cabinet dry magnet magsafe tempered glass film kitset
monolight tracking vali balo combo kits kit bank connect connection makeup make up serial seri firmware ip view multiview multi tower city river riverside west east north south street ward district receiver recorder usbc typec link bowens bowen mounts pl mark mk stick only without body set pcs pc pair style loai the fullvat full
`));

const COLORS = new Set(list(`
black white silver grey gray red blue green orange pink purple gold golden yellow brown titanium
den trang xam bac do xanh hong tim vang nau
`));

// Words that tell versions of one model apart. The strong ones name another product.
const STRONG_QUALIFIERS = new Set(list('pro max plus mini ultra lite se air ii iii iv adv neo s'));
const WEAK_QUALIFIERS = new Set(list('combo kit ai evo hub standard'));

// Chat filler, compared without accents. Vietnamese words are only listed when they also occur in
// product names; the rest never match anything.
const STOP = new Set(list(`
a ah ak ui oi uh u hi hello helo hey alo chao good morning afternoon evening xin da dạ vang uh uhm um uhu ok oke okay okie okela
anh chi em ban b bn mn minh mik mk mink toi tui t ad admin shop sop store kingcom kingcomvn newlite ben cua hang chinh
cho can tim mua muon hoi xem coi nhin thu lay dat chot gui nhan nhe nha nhen nhak nhi nhỉ nhe hen ha hả ho giup gium dum voi vs va
co khong ko k kh hok hong hem hk khum hông không la thi ma de duoc dc đc dk được roi rui rồi san sang sp spham san pham mau ma model
hang con het chua kg khg nao gi j z sao vay nay do kia day đây đấy ay nua them lai cung luon nhu the thế thui thoi
gia bao nhieu nhiu bnh ntn tien vnd vnđ dong km khuyen mai sale giam freeship ship giao van chuyen don mvd vat hoa hđ hd
tu van tham khao thong tin inbox ib rep tra loi link web website shopee shoppe shope lazada tiktok zalo fb face facebook messenger
loai dong cai chiec bo cap goi hop may ngan sach tam khoang tren duoi toi da max min re dat hon nhat
buoi trua chieu toi ngay mai hom nay qua tuan thang gio phut luc khi nao bay
hien tai dang se da vua moi cu tot dep ngon chuan xin xo ben bi
va hoac hay nhung neu vi nen boi tai do thuoc trong ngoai tren duoi giua truoc sau cac nhung moi tung vai mot hai ba bon nam
i you your my we us it this that is are was be do does did have has had will would could can may please pls thanks thank thx
want need buy looking look find get got give tell know about any some what when where which how much many price stock available
availability back in stock item product products cost model code information info like pay if there here now today tomorrow yes no not
estimate hmc hcm hn tphcm more when get would check trc trước replacement spare part parts bank banking test demo review unbox order oder pre preorder free fix error
my mine our their hello there here please help support contact phone number address staff
`).map(word => word.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd')));

// Brands customers name that the shop may not carry. The catalog always wins over this list.
const OTHER_BRANDS = new Set(list(`
godox aputure amaran sigma tamron rode shure sennheiser behringer takstar samson focusrite yamaha jbl bose dji neewer manfrotto
benro sirui lowepro hoya tiffen polarpro atomos elgato razer hyperx baseus ugreen anker laowa tokina meike ttartisan 7artisans
yongnuo raynox binai jinbei marshall sirui nitecore nitze tilta profoto broncolor aodelan phottix jinbei weifeng yunteng beike
coman fotopro joby peakdesign thinktank insta360 gopro ricoh hasselblad pentax olympus aver rapoo dareu asus dell epson xgimi
wanbo magcubic hoco remax mcdodo soundpeats marshall harman presonus mackie audiotechnica akg neumann tascam lewitt
soundcraft alesis motu universalaudio steinberg presonus arturia novation
`));

// What each of those brands is known for, to offer something comparable from the shop.
const OTHER_BRAND_TYPES = {
  light: 'godox aputure amaran neewer profoto broncolor aodelan jinbei yongnuo',
  lens: 'sigma tamron tokina meike ttartisan 7artisans laowa',
  mic: 'rode shure sennheiser takstar samson akg neumann lewitt audiotechnica tascam',
  mixer: 'behringer focusrite yamaha presonus mackie soundcraft alesis motu steinberg arturia novation',
  speaker: 'jbl bose marshall harman soundpeats',
  tripod: 'manfrotto benro sirui beike weifeng yunteng coman joby fotopro',
  filter: 'hoya tiffen polarpro',
  monitor: 'atomos',
  switcher: 'elgato',
  bag: 'lowepro peakdesign thinktank',
  battery: 'baseus anker ugreen',
  projector: 'xgimi wanbo magcubic epson'
};
const OTHER_BRAND_TYPE = Object.fromEntries(Object.entries(OTHER_BRAND_TYPES).flatMap(([type, names]) => names.split(' ').map(name => [name, type])));

// Makers of the customer's devices: they never identify one of the shop's own products.
const DEVICE_WORDS = new Set(list(`
sony canon nikon fujifilm fuji panasonic lumix leica dji osmo gopro insta360 insta iphone samsung galaxy ipad macbook android
xiaomi oppo vivo huawei bmpcc blackmagic ronin mavic
`));

module.exports = { COLORS, DEVICE_WORDS, GENERIC, OTHER_BRAND_TYPE, OTHER_BRANDS, STOP, STRONG_QUALIFIERS, WEAK_QUALIFIERS };

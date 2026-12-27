// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 MrCryptHODL, trading as Bitpify.com, and the Bitpify contributors.

/**
 * The built-in directory of parcel carriers. A shop picks the ones it offers in Settings > Shipping
 * and delivery (lib/carrierChoice.ts). An id is stable: orders keep it, so never rename or remove one.
 *
 * `url` is the tracking link, `{n}` the tracking number. `null` means no link with the number in it could
 * be verified: buyers then see the number and, when there is one, a link to the carrier's `page`.
 * Add a link only when it is confirmed by the carrier or by one of the sources below. Never guess one.
 *
 * Source (`src`), checked December 2026:
 *   u  the carrier catalog of the open-source `universal-parcel-scraper` package (npm 0.1841.6; the catalog is AGPL-3.0-only)
 *   n  the open-source jkeen/tracking_number_data set
 *   s  the list this shop software shipped before the directory
 *   x  the carrier's own site
 */
export type Listed = {
  id: string;
  name: string;
  /** Countries it is mainly for (ISO codes); empty = international. */
  countries: string[];
  url: string | null;
  page: string | null;
  src: string;
};

type Row = [id: string, name: string, countries: string, url: string | null, src: string, page?: string];

// International and general.
const INTERNATIONAL: Row[] = [
  ['four_px', '4PX', '', 'https://track.4px.com/#/result/0/{n}', 'u'],
  ['amazon_uk', 'Amazon Logistics UK', 'GB', 'https://track.amazon.co.uk/tracking/{n}', 'u'],
  ['an_post', 'An Post', 'IE', 'https://www.anpost.com/Post-Parcels/Track/History?item={n}', 'u'],
  ['anjun', 'Anjun Logistics', '', 'https://anjuntrack.com/trackQuery?t={n}', 'u'],
  ['apc', 'APC Postal Logistics', 'US', 'https://tracking.apc-pli.com/{n}', 'u'],
  ['asendia_usa', 'Asendia USA', 'US', 'https://track.asendia.com/track/{n}', 'u'],
  ['australia_post', 'Australia Post', 'AU', 'https://auspost.com.au/mypost/track/details/{n}', 'u'],
  ['bpost', 'bpost', 'BE', null, 'u', 'https://track.bpost.cloud/'],
  ['bpost_international', 'bpost international', '', null, 'u', 'https://track.bpost.cloud/'],
  ['better_trucks', 'Better Trucks', 'US', 'https://tracking.bettertrucks.com/tracking?trackingNumber={n}', 'u'],
  ['canada_post', 'Canada Post', 'CA', 'https://www.canadapost-postescanada.ca/track-reperage/en#/search?searchFor={n}', 'n'],
  ['canpar', 'Canpar', 'CA', 'https://www.canpar.com/en/tracking/track.htm?barcode={n}', 'u'],
  ['cdl', 'CDL Last Mile', 'US', 'https://apps.cdldelivers.com/Tracking-Page/track?id={n}', 'u'],
  ['china_post', 'China Post', 'CN', null, 'u', 'https://www.ems.com.cn/mailtracking/you_jian_cha_xun.html'],
  ['chronopost', 'Chronopost', 'FR', 'https://www.chronopost.fr/tracking-no-cms/suivi-page?langue=fr&listeNumerosLT={n}', 'u'],
  ['colissimo', 'Colissimo', 'FR', 'https://www.laposte.fr/outils/suivre-vos-envois?code={n}', 'u'],
  ['coordinadora', 'Coordinadora', 'CO', 'https://rastreo.coordinadora.com/?guia={n}', 'u'],
  ['correios', 'Correios', 'BR', 'https://rastreamento.correios.com.br/app/index.php?objetos={n}', 'u'],
  ['correos', 'Correos', 'ES', 'https://www.correos.es/es/es/herramientas/localizador/envios/detalle?tracking-number={n}', 'u'],
  ['ctt', 'CTT', 'PT', 'https://www.ctt.pt/feapl_2/app/open/objectSearch/objectSearch.jspx?objects={n}', 'u'],
  ['ctt_express', 'CTT Express', 'ES PT', 'https://shipping-tracking.production.cloud2.cttexpress.com/?sc={n}', 'u'],
  ['cyprus_post', 'Cyprus Post', 'CY', null, 'u', 'https://www.cypruspost.post/en/track-n-trace-results'],
  ['delnext', 'Delnext', 'PT ES', 'https://www.delnext.com/PT/track_your_parcel?tracking_code={n}', 'u'],
  ['deutsche_post', 'Deutsche Post', 'DE', 'https://www.dhl.de/en/privatkunden/dhl-sendungsverfolgung.html?piececode={n}', 'u'],
  ['dhl', 'DHL', '', 'https://www.dhl.com/en/express/tracking.html?AWB={n}', 's'],
  ['dhl_ecommerce', 'DHL eCommerce', '', 'https://www.dhl.com/ch-en/home/tracking.html?tracking-id={n}&submit=1', 'u'],
  ['dhl_ecommerce_asia', 'DHL eCommerce Asia', '', 'https://www.dhl.com/ch-en/home/tracking.html?tracking-id={n}&submit=1', 'u'],
  ['dhl_express', 'DHL Express', '', 'https://www.dhl.com/gb-en/home/tracking/tracking-express.html?submit=1&tracking-id={n}', 'u'],
  ['dpd', 'DPD', '', 'https://www.dpdgroup.com/nl/mydpd/my-parcels/track?lang=en&parcelNumber={n}', 'n'],
  ['dpd_local', 'DPD Local', 'GB', 'https://track.dpdlocal.co.uk/?reference={n}', 'u'],
  ['dpd_uk', 'DPD UK', 'GB', 'https://track.dpd.co.uk/?reference={n}', 'u'],
  ['dx', 'DX', 'GB IE', 'https://my.dxdelivery.com/query?tracking_number={n}', 'u'],
  ['estes', 'Estes', 'US', 'https://www.estes-express.com/myestes/shipment-tracking/?type=PRO&query={n}', 'u'],
  ['evri', 'Evri', 'GB', 'https://www.evri.com/track/parcel/{n}/details', 'u'],
  ['fedex', 'FedEx', '', 'https://www.fedex.com/fedextrack/?trknbr={n}', 'u'],
  ['fedex_freight', 'FedEx Freight', 'US CA MX', 'https://www.fedexfreight.com/fedextrack/?trknbr={n}', 'u'],
  ['first_global', 'First Global Logistics', '', 'https://track.fgmailconnect.co.nz/?id={n}', 'u'],
  ['gls', 'GLS', '', 'https://gls-group.eu/EU/en/parcel-tracking?match={n}', 'u'],
  ['gofo', 'GOFO', 'US', 'https://www.gofo.com/us/track?searchID={n}', 'u'],
  ['heppner', 'Heppner', 'FR CH BE LU', null, 'u', 'https://www.heppner-group.com/destinataire-suivez-votre-marchandise/'],
  ['iceland_post', 'Iceland Post', 'IS', 'https://posturinn.is/einstaklingar/mottaka/fylgstu-med-sendingunni-thinni/?q={n}', 'u'],
  ['israel_post', 'Israel Post', 'IL', 'https://israelpost.co.il/%D7%9E%D7%A2%D7%A7%D7%91-%D7%9E%D7%A9%D7%9C%D7%95%D7%97%D7%99%D7%9D?OpenForm&itemcode={n}', 'u'],
  ['japan_post', 'Japan Post', 'JP', 'https://trackings.post.japanpost.jp/services/srv/search/direct?reqCodeNo1={n}&locale=en', 'u'],
  ['lasership', 'Lasership', 'US', 'https://www.ontrac.com/tracking/?number={n}', 'u'],
  ['latvia_post', 'Latvia Post', 'LV', 'https://mans.pasts.lv/track?locale=lv-LV&id={n}', 'u'],
  ['lietuvos_pastas', 'Lietuvos paštas', 'LT', 'https://lpexpress.lt/track?parcel={n}', 'u'],
  ['lone_star_overnight', 'Lone Star Overnight', 'US', 'https://www.lso.com/tracking?airbillnos={n}', 'u'],
  ['mondial_relay', 'Mondial Relay', 'FR BE ES LU PT NL', 'https://www.mondialrelay.fr/suivi-de-colis/?numeroExpedition={n}', 'u'],
  ['new_zealand_post', 'New Zealand Post', 'NZ', 'https://www.nzpost.co.nz/tools/tracking?trackid={n}', 'u'],
  ['ninja_van', 'Ninja Van', 'SG MY PH ID TH VN', 'https://www.ninjavan.co/en-my/tracking?id={n}', 'u'],
  ['ontrac', 'OnTrac', 'US', 'https://www.ontrac.com/tracking/?number={n}', 'u'],
  ['packeta', 'Packeta (Zásilkovna)', 'CZ SK HU RO PL', 'https://tracking.packeta.com/en/{n}', 'u'],
  ['pitney_bowes', 'Pitney Bowes', 'US GB', 'https://trackpb.shipment.co/track/{n}', 'u'],
  ['poste_italiane', 'Poste Italiane', 'IT', 'https://www.poste.it/cerca/index.html#/risultati-spedizioni/{n}', 'u'],
  ['postnl', 'PostNL', 'NL', 'https://postnl.post/track?barcodes={n}', 'u'],
  ['postnord', 'PostNord', 'SE DK NO FI', 'https://tracking.postnord.com/en/?id={n}', 'u'],
  ['purolator', 'Purolator', 'CA', 'https://www.purolator.com/en/shipping/tracker?pins={n}', 'u'],
  ['qxpress', 'Qxpress', 'SG KR JP HK TW', 'https://www.tracxlogis.com/tracking?trackingNo={n}', 'u'],
  ['royal_mail', 'Royal Mail', 'GB', 'https://www.royalmail.com/track-your-item#/tracking-results/{n}', 'u'],
  ['sagawa', 'Sagawa', 'JP', null, 'u', 'https://k2k.sagawa-exp.co.jp/p/sagawa/web/okurijoinput.jsp'],
  ['sendle', 'Sendle', 'AU', 'https://www.sendle.com/tracking?ref={n}', 'u'],
  ['sf_express', 'SF Express', 'CN HK', 'https://htm.sf-express.com/tw/en/dynamic_function/waybill/#search/bill-number/{n}', 'u'],
  ['singapore_post', 'Singapore Post', 'SG', 'https://www.singpost.com/track-items?tracknumber={n}', 'u'],
  ['southwest_cargo', 'Southwest Air Cargo', 'US', null, 'u', 'https://www.swacargo.com/swacargo_com_ui/manage/tracking'],
  ['speedx', 'SpeedX', 'US', 'https://tracking.speedx.io/{n}', 'u'],
  ['startrack', 'StarTrack', 'AU', 'https://auspost.com.au/mypost/track/details/{n}', 'u'],
  ['swiss_post', 'Swiss Post', 'CH LI', 'https://www.post.ch/swisspost-tracking?formattedParcelCodes={n}', 'u'],
  ['tforce_final_mile', 'TForce Final Mile', 'US CA', 'https://direct.tfesg.com/finalmiletrack/Track?trackingNumber={n}&brand=0', 'u'],
  ['tnt', 'TNT', '', 'https://www.tnt.com/express/en_gb/site/shipping-tools/tracking.html?searchType=con&cons={n}', 'u'],
  ['toll_ipec', 'Toll IPEC', 'AU NZ', 'https://www.myteamge.com/?externalSearchQuery={n}', 'u'],
  ['uniuni', 'UniUni', 'CA US', 'https://www.uniuni.com/tracking/?no={n}', 'u'],
  ['ups', 'UPS', '', 'https://www.ups.com/track?tracknum={n}', 's'],
  ['usps', 'USPS', 'US', 'https://tools.usps.com/go/TrackConfirmAction?tLabels={n}', 's'],
  ['veho', 'Veho', 'US', 'https://track.shipveho.com/#/trackingid/{n}', 'u'],
  ['venipak', 'Venipak', 'LT LV EE', 'https://venipak.com/lt/en/tracking/track/{n}', 'u'],
  ['whistl', 'Whistl', 'GB', 'https://web.parcelhub.net/Tracking/reference/{n}', 'u'],
  ['xpo', 'XPO', 'US CA MX', 'https://ext-web.ltl-xpo.com/public-app/shipments?referenceNumber={n}', 'u'],
  ['yamato', 'Yamato', 'JP', null, 'u', 'https://toi.kuronekoyamato.co.jp/cgi-bin/tneko'],
  ['yunexpress', 'YunExpress', 'CN', 'https://www.yuntrack.com/parcelTracking?id={n}', 'n'],
];

// Mainly one country or region.
const BY_COUNTRY: Row[] = [
  ['aramex_au', 'Aramex Australia', 'AU', 'https://www.aramex.com.au/tools/track?l={n}', 'u'],
  ['hunter_express', 'Hunter Express', 'AU', null, 'u', 'https://portal.hunterexpress.com.au/'],
  ['couriers_please', 'Couriers Please', 'AU', 'https://www.couriersplease.com.au/tools-track?no={n}', 'u'],
  ['allied_express', 'Allied Express', 'AU', null, 'u', 'https://www.alliedexpress.com.au/'],
  ['direct_couriers', 'Direct Couriers', 'AU NZ', 'https://appsrv.directcouriers.com.au/online/jobtrackgen.cl?job_id={n}', 'u'],
  ['northline', 'Northline', 'AU', 'https://track.northline.com.au/status/{n}', 'u'],
  ['austrian_post', 'Österreichische Post', 'AT', 'https://www.post.at/v2/tnt/en/item-details?snr={n}', 'u'],
  ['speedy', 'Speedy', 'BG RO', 'https://myspeedy.speedy.bg/pub/tracking/{n}', 'u'],
  ['intelcom', 'Intelcom', 'CA', 'https://dragonflyshipping.ca/en/track-your-package/?tracking-id={n}', 'u'],
  ['loomis', 'Loomis', 'CA', 'https://loomisexpress.com/loomship/Track/TrackResults?t=WAYBILL&s={n}', 'u'],
  ['dhl_paket', 'DHL Paket', 'DE', 'https://www.dhl.de/en/privatkunden/dhl-sendungsverfolgung.html?piececode={n}', 'u'],
  ['hermes', 'Hermes', 'DE', 'https://www.myhermes.de/empfangen/sendungsverfolgung/sendungsinformation#{n}', 'u'],
  ['seur', 'SEUR', 'ES PT', 'https://www.seur.com/miseur/mis-envios?tracking={n}', 'u'],
  ['colis_prive', 'Colis Privé', 'FR BE LU', 'https://www.colisprive.com/moncolis/pages/DetailColis.aspx?numColis={n}&lang=fr', 'u'],
  ['parcelforce', 'Parcelforce', 'GB', 'https://www.royalmail.com/track-your-item#/tracking-results/{n}', 'u'],
  ['yodel', 'Yodel', 'GB', 'https://www.yodel.co.uk/tracking/{n}', 'n'],
  ['dhl_parcel_uk', 'DHL Parcel UK', 'GB', 'https://track.dhlecommerce.co.uk/?con={n}', 'u'],
  ['tuffnells', 'Tuffnells', 'GB', 'https://www.tuffnells.co.uk/track/{n}', 'u'],
  ['acs_courier', 'ACS Courier', 'GR CY', null, 'x', 'https://acscourier.net/en/track-and-trace'],
  ['fastway_ie', 'Fastway', 'IE', null, 'x', 'https://www.fastway.ie/'],
  ['dpd_ireland', 'DPD Ireland', 'IE', 'https://www.dpd.ie/tracking/?consignmentNumber={n}', 'u'],
  ['dtdc', 'DTDC', 'IN', null, 'u', 'https://www.dtdc.com/track-your-shipment/'],
  ['india_post', 'India Post', 'IN', null, 'x', 'https://www.indiapost.gov.in/'],
  ['delhivery', 'Delhivery', 'IN', null, 'u', 'https://www.delhivery.com/tracking'],
  ['professional_couriers', 'Professional Couriers', 'IN', null, 'u', 'https://www.tpcindia.com/'],
  ['xpressbees', 'XpressBees', 'IN', 'https://shipmentv2.xpressbees.com/orders/tracking/{n}', 'u'],
  ['ecom_express', 'Ecom Express', 'IN', null, ''],
  ['ekart', 'Ekart', 'IN', 'https://ekartlogistics.com/ekartlogistics-web/shipmenttrack/{n}', 'u'],
  ['shadowfax', 'Shadowfax', 'IN', 'https://tracker.shadowfax.in/#/awb/{n}', 'u'],
  ['blue_dart', 'Blue Dart', 'IN', 'https://www.bluedart.com/trackdartresultthirdparty?trackFor=0&trackNo={n}', 'u'],
  ['brt', 'BRT', 'IT', 'https://vas.brt.it/vas/sped_det_new.htm?brtCode={n}&lang=en', 'u'],
  ['gls_italy', 'GLS Italy', 'IT SM', 'https://gls-group.com/IT/it/servizi-online/ricerca-spedizioni/?match={n}&type=NAT', 'u'],
  ['ecohai', 'Ecohai', 'JP', null, 'u', 'https://client.ecohai.co.jp/tracking'],
  ['seino', 'Seino', 'JP', 'https://track.seino.co.jp/cgi-bin/gnpquery.pgm?GNPNO1={n}', 'u'],
  ['fukuyama', 'Fukuyama', 'JP', 'https://corp.fukutsu.co.jp/online/tracking_no_hunt/{n}', 'u'],
  ['nippon_express', 'Nippon Express', 'JP', 'https://lp-trace.nittsu.co.jp/web/webarpaa702.srv?LANG=JP&denpyoNo1={n}', 'u'],
  ['dhl_parcel_nl', 'DHL Parcel', 'NL BE', 'https://my.dhlecommerce.nl/home/tracktrace/{n}', 'u'],
  ['dpd_nl', 'DPD Netherlands', 'NL', 'https://www.dpdgroup.com/nl/mydpd/my-parcels/search?lang=en&parcelNumber={n}', 'u'],
  ['bring', 'Bring', 'NO SE DK FI', 'https://sporing.bring.no/sporing/{n}?lang=en', 'u'],
  ['inpost', 'InPost', 'PL', 'https://inpost.pl/sledzenie-przesylek?number={n}', 's'],
  ['ptt', 'PTT', 'TR', null, 'u', 'https://www.ptt.gov.tr/'],
  ['yurtici_kargo', 'Yurtiçi Kargo', 'TR', 'https://www.yurticikargo.com/tr/online-servisler/gonderi-sorgula?code={n}', 'u'],
  ['aras_kargo', 'Aras Kargo', 'TR', 'https://kargotakip.araskargo.com.tr/mainpage.aspx?code={n}', 'u'],
  ['surat_kargo', 'Sürat Kargo', 'TR', 'https://www.suratkargo.com.tr/KargoTakip/?kargotakipno={n}', 'u'],
  ['old_dominion', 'Old Dominion', 'US', 'https://www.odfl.com/us/en/tools/trace-track-ltl-freight.html?proNumbers={n}', 'u'],
  ['rl_carriers', 'R+L Carriers', 'US', 'https://www.rlcarriers.com/freight/shipping/shipment-tracing?pro={n}&docType=PRO&source=web', 'u'],
  ['pilot_freight', 'Pilot Freight', 'US', 'https://delivers.maersk.com/tracking/{n}', 'u'],
  ['fastway_za', 'Fastway South Africa', 'ZA', 'https://www.fastway.co.za/our-services/track-your-parcel/?l={n}', 'u'],
  ['skynet_za', 'Skynet', 'ZA', 'https://web.skynet.co.za:5002/T?R={n}', 'u'],
  ['nova_poshta', 'Nova Poshta', 'UA', 'https://novaposhta.ua/tracking/?cargo_number={n}', 's'],
  ['ukrposhta', 'Ukrposhta', 'UA', 'https://track.ukrposhta.ua/tracking_UA.html?barcode={n}', 's'],
  ['meest', 'Meest', 'UA PL US CA', 'https://t.meest-group.com/n/{n}', 'u'],
  ['poczta_polska', 'Poczta Polska', 'PL', 'https://emonitoring.poczta-polska.pl/?lang=en&numer={n}', 'u'],
  ['magyar_posta', 'Magyar Posta', 'HU', 'https://www.posta.hu/nyomkovetes/nyitooldal?searchvalue={n}', 'u'],
  ['ceska_posta', 'Česká pošta', 'CZ', 'https://www.postaonline.cz/trackandtrace/-/zasilka/{n}', 'u'],
  ['slovenska_posta', 'Slovenská pošta', 'SK', 'https://www.posta.sk/sledovanie-zasielok#parcel={n}', 'u'],
  ['omniva', 'Omniva', 'EE LV LT', 'https://minu.omniva.ee/track/{n}', 'u'],
  ['posti', 'Posti', 'FI EE LV LT', 'https://www.posti.fi/en/tracking/{n}', 'u'],
  ['sameday', 'Sameday', 'RO BG', null, 'u', 'https://sameday.ro/status-colet/'],
  ['cargus', 'Cargus', 'RO', 'https://www.cargus.ro/personal/urmareste-coletul/?tracking_number={n}', 'u'],
  ['fan_courier', 'Fan Courier', 'RO', 'https://www.fancourier.ro/awb-tracking/?tracking={n}', 'u'],
  ['econt', 'Econt', 'BG', 'https://www.econt.com/services/track-shipment/{n}', 'u'],
];

export const DIRECTORY: readonly Listed[] = [...INTERNATIONAL, ...BY_COUNTRY].map(([id, name, cc, url, src, page]) => ({
  id, name, countries: cc ? cc.split(' ') : [], url, page: page ?? null, src,
}));

const BY_ID = new Map(DIRECTORY.map((c) => [c.id, c]));
export const listedCarrier = (id: string): Listed | undefined => BY_ID.get(id);

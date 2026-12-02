// SPDX-License-Identifier: GPL-3.0-or-later
// cases.js - self-made map variant files for the conformance test between the
// editor's format core (js/core/mapvar.js) and the game client's core
// ("mapvar_selftest <file>"). Only made-up numbers and texts.
//
// cases() -> [{name, bytes: Buffer}] in a fixed order. expected.json holds the
// client's decision for each case (OK + checksum, or INVALID), recorded with
// tests/conformance/run-client.js.
'use strict';

const HEAD = {
  format: 'steelbound-map-variant', format_version: 1, game: 'loc', map: 10,
  name: 'Synthetic Test Layout', license: 'CC-BY-SA-4.0',
};

// JSON text from ordered [key, raw JSON] pairs
const obj = (pairs, sep) => '{' + pairs.map(([k, v]) => JSON.stringify(k) + ':' + (sep || ' ') + v).join(', ') + '}';
const val = (v) => (typeof v === 'string' && v.startsWith('RAW:') ? v.slice(4) : JSON.stringify(v));
function doc(extra, omit) {
  const pairs = [];
  for (const k of Object.keys(HEAD)) if (!(omit || []).includes(k)) pairs.push([k, val(HEAD[k])]);
  for (const [k, v] of extra || []) pairs.push([k, val(v)]);
  return obj(pairs);
}
const raw = (s) => 'RAW:' + s;
// the same with format_version 2 (single buildings)
const doc2 = (extra, omit) => doc(extra, omit).replace('"format_version": 1', '"format_version": 2');
// and with format_version 3 (other map objects)
const doc3 = (extra, omit) => doc(extra, omit).replace('"format_version": 1', '"format_version": 3');
const blist = (entries) => raw('[' + entries.join(', ') + ']');
const B = (s) => Buffer.from(s, 'utf8');
// made-up local paths, split so the repository check does not take them for real ones
const U = 'Us' + 'ers', HM = '/ho' + 'me/';
// a valid document whose "author" text is the given raw bytes
function authorBytes(bytes) {
  const [pre, post] = doc([['author', 'QQ']]).split('"QQ"');
  return Buffer.concat([B(pre + '"'), Buffer.from(bytes), B('"' + post)]);
}

function cases() {
  const c = [];
  const add = (name, text) => c.push({ name, bytes: Buffer.isBuffer(text) ? text : B(text) });

  // ---- valid
  add('min', doc());
  add('example_full', doc([
    ['author', 'tester'], ['description', 'Only made-up numbers.'], ['variant_version', 3],
    ['modes', ['conquest', 'capture_the_container']],
    ['bases', raw('[{"id": 2, "pos": [6000.5, 7000], "yaw": 90, "side": "neutral", "strength": 120}, {"id": 0, "strength": "invulnerable"}]')],
    ['battle_royal_starts', raw('[{"id": 4, "pos": [5000, 120.25, 5100]}]')],
    ['ctc', raw('{"home": [0, 2]}')], ['match', raw('{"time_limit_s": 900}')],
  ]));
  add('reordered_keys', '{"license":"CC0-1.0","map":3,"name":"Order","game":"loc","format_version":1,"format":"steelbound-map-variant"}');
  add('bom', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), B(doc())]));
  add('whitespace_crlf_tabs', doc().replace(/, /g, ',\r\n\t'));
  add('all_modes_listed', doc([['modes', ['battle_royal', 'conquest', 'capture_the_container']]]));
  add('one_mode', doc([['modes', ['battle_royal']]]));
  add('bases_sorted_on_write', doc([['bases', raw('[{"id": 9, "side": 1}, {"id": 3, "side": 0}, {"id": 5, "yaw": 1}]')]]));
  add('bases_empty_list', doc([['bases', raw('[]')]]));
  add('starts_empty_list', doc([['battle_royal_starts', raw('[]')]]));
  add('ctc_empty_object', doc([['ctc', raw('{}')]]));
  add('match_empty_object', doc([['match', raw('{}')]]));
  add('pos_bounds', doc([['bases', raw('[{"id": 0, "pos": [0, 14000]}, {"id": 63, "pos": [14000.00, 0.0]}]')]]));
  add('pos_round_half_up', doc([['bases', raw('[{"id": 1, "pos": [100.125, 100.124]}]')]]));
  add('pos_many_decimals', doc([['bases', raw('[{"id": 1, "pos": [100.1299999, 0.005]}]')]]));
  add('pos_round_to_max', doc([['bases', raw('[{"id": 1, "pos": [13999.995, 1]}]')]]));
  add('yaw_normalised', doc([['bases', raw('[{"id": 1, "yaw": -90}, {"id": 2, "yaw": 720.5}, {"id": 3, "yaw": 359.999}, {"id": 4, "yaw": -0.004}]')]]));
  add('yaw_limits', doc([['bases', raw('[{"id": 1, "yaw": 36000}, {"id": 2, "yaw": -36000}]')]]));
  add('strength_steps', doc([['bases', raw('[{"id": 1, "strength": 10}, {"id": 2, "strength": 490}]')]]));
  add('starts_full', doc([['battle_royal_starts', raw('[{"id": 9, "pos": [1, -1000, 2]}, {"id": 0, "yaw": 45}, {"id": 5, "pos": [3, 10000, 4], "yaw": 1.5}]')]]));
  add('starts_neg_small_y', doc([['battle_royal_starts', raw('[{"id": 1, "pos": [10, -0.05, 20]}]')]]));
  add('time_limits', doc([['match', raw('{"time_limit_s": 60}')]]));
  add('time_limit_max', doc([['match', raw('{"time_limit_s": 7200}')]]));
  add('variant_version_max', doc([['variant_version', 1000000]]));
  add('map_bounds_0', doc([['author', 'a']]).replace('"map": 10', '"map": 0'));
  add('map_bounds_26', doc().replace('"map": 10', '"map": 26'));
  add('neg_zero_numbers', doc([['bases', raw('[{"id": 1, "yaw": -0, "pos": [-0, -0.0]}]')]]));
  add('sixteen_bases', doc([['bases', raw('[' + Array.from({ length: 16 }, (_, i) => '{"id": ' + i + ', "side": 1}').join(', ') + ']')]]));
  add('ten_starts', doc([['battle_royal_starts', raw('[' + Array.from({ length: 10 }, (_, i) => '{"id": ' + i + ', "yaw": ' + i + '}').join(', ') + ']')]]));
  // texts: cleaning
  add('text_unicode', doc([['author', 'Zoë 東京 \ud83d\ude00'], ['description', 'Line one\nline two']]));
  add('text_escapes', doc([['description', raw('"a\\tb\\r\\nc\\/d \\"q\\" \\\\ \\u00e4\\u0001\\u007f end"')]]));
  add('text_surrogate_escape', doc([['author', raw('"x\\ud83d\\ude00y"')]]));
  add('text_paths_removed', doc([['description', 'see C:\\' + U + '\\someone\\map.json and ' + HM + 'me/x and \\\\' + 'server\\share ok']]));
  add('text_mail_removed', doc([['author', 'me someone@example.com x'], ['description', 'a@b.c a@bc. @x.y keep']]));
  add('text_misc_personal', doc([['description', 'file:///x %USERPROFILE%\\a AppData ~/doc (D:\\x) d:/y fine']]));
  add('text_whitespace', doc([['name', '  many   spaces\there  '], ['description', '\n\n a \n\n\n\n b  \r c \r\n\r\n\r\n d ']]));
  add('text_newline_in_name', doc([['name', 'two\nlines']]));
  add('text_name_63_bytes', doc([['name', 'x'.repeat(61) + 'é']]));
  add('text_desc_511', doc([['description', 'y'.repeat(511)]]));
  add('text_author_47', doc([['author', 'z'.repeat(47)]]));
  add('license_chars', doc().replace('CC-BY-SA-4.0', 'GPL-3.0+.x'));
  add('author_empty', doc([['author', '']]));
  add('author_only_path', doc([['author', 'C:\\' + U + '\\me']]));
  add('del_char_raw', doc([['author', 'a\u007fb']]));
  add('utf8_4byte_raw', doc([['author', '\u{10FFFF}']]));
  add('utf8_raw_2_3_4_bytes', authorBytes([0xc3, 0xa4, 0xe2, 0x82, 0xac, 0xf0, 0x9f, 0x98, 0x80]));
  // format_version 2: single buildings
  add('v2_min', doc2());
  add('v2_buildings_empty_list', doc2([['buildings', raw('[]')]]));
  add('v2_buildings_example', doc2([['buildings', blist(['{"yaw": 45.5, "type": 942, "index": 7}', '{"index": 2, "type": 940, "pos": [1000.25, 2000]}'])]]));
  add('v2_buildings_sorted_on_write', doc2([['buildings', blist(['{"index": 300, "type": 946, "yaw": 1}', '{"index": 12, "type": 944, "pos": [5, 6]}', '{"index": 299, "type": 940, "pos": [7, 8], "yaw": 9}', '{"index": 0, "type": 942, "yaw": 0}'])]]));
  add('v2_building_bounds', doc2([['buildings', blist(['{"index": 0, "type": 940, "pos": [0, 14000]}', '{"index": 4095, "type": 946, "pos": [14000.00, 0.0]}'])]]));
  add('v2_building_types_all', doc2([['buildings', blist(['{"index": 1, "type": 940, "yaw": 10}', '{"index": 2, "type": 942, "yaw": 20}', '{"index": 3, "type": 944, "yaw": 30}', '{"index": 4, "type": 946, "yaw": 40}'])]]));
  add('v2_building_yaw_normalised', doc2([['buildings', blist(['{"index": 1, "type": 940, "yaw": -90}', '{"index": 2, "type": 940, "yaw": 720.5}', '{"index": 3, "type": 940, "yaw": 359.999}', '{"index": 4, "type": 940, "yaw": -0.004}', '{"index": 5, "type": 940, "yaw": 36000}', '{"index": 6, "type": 940, "yaw": -36000}'])]]));
  add('v2_building_pos_round', doc2([['buildings', blist(['{"index": 1, "type": 942, "pos": [100.125, 100.124]}', '{"index": 2, "type": 942, "pos": [13999.995, 0.005]}', '{"index": 3, "type": 942, "pos": [100.1299999, 1]}'])]]));
  add('v2_building_neg_zero', doc2([['buildings', blist(['{"index": 8, "type": 944, "yaw": -0, "pos": [-0, -0.0]}'])]]));
  add('v2_buildings_64', doc2([['buildings', blist(Array.from({ length: 64 }, (_, i) => '{"index": ' + (4095 - i * 61) + ', "type": ' + [940, 942, 944, 946][i % 4] + ', "yaw": ' + i * 5.25 + '}'))]]));
  add('v2_buildings_full', doc2([
    ['author', 'tester'], ['modes', ['conquest']],
    ['ctc', raw('{"home": [1, 2]}')], ['match', raw('{"time_limit_s": 1200}')],
    ['buildings', blist(['{"index": 40, "type": 944, "pos": [6100, 7100], "yaw": 180}', '{"index": 39, "type": 940, "yaw": 3.75}'])],
    ['battle_royal_starts', raw('[{"id": 2, "yaw": 90}]')],
    ['bases', raw('[{"id": 2, "pos": [6000.5, 7000], "yaw": 90}]')],
  ]));
  add('v2_buildings_before_version', '{"buildings":[{"index":5,"type":946,"pos":[1,2]}],"license":"CC0-1.0","map":3,"name":"Order","game":"loc","format_version":2,"format":"steelbound-map-variant"}');

  // format_version 3: other map objects (scenery, obstacles)
  add('v3_objects_empty_list', doc3([['objects', raw('[]')]]));
  add('v3_no_new_fields', doc3([['match', raw('{"time_limit_s": 600}')]]));
  add('v3_objects_example', doc3([['objects', blist(['{"yaw": 12.25, "type": 840, "index": 30}', '{"index": 4, "type": 974, "pos": [700.5, 800]}'])]]));
  add('v3_objects_sorted_on_write', doc3([['objects', blist(['{"index": 900, "type": 806, "yaw": 1}', '{"index": 12, "type": 1000, "pos": [5, 6]}', '{"index": 899, "type": 862, "pos": [7, 8], "yaw": 9}', '{"index": 0, "type": 0, "yaw": 0}'])]]));
  add('v3_object_bounds', doc3([['objects', blist(['{"index": 0, "type": 0, "pos": [0, 14000]}', '{"index": 4095, "type": 65534, "pos": [14000.00, 0.0]}'])]]));
  add('v3_object_types_near_reserved', doc3([['objects', blist(['{"index": 1, "type": 935, "yaw": 1}', '{"index": 2, "type": 937, "yaw": 2}', '{"index": 3, "type": 939, "yaw": 3}', '{"index": 4, "type": 941, "yaw": 4}', '{"index": 5, "type": 948, "yaw": 5}', '{"index": 6, "type": 1183, "yaw": 6}', '{"index": 7, "type": 1185, "yaw": 7}'])]]));
  add('v3_object_yaw_normalised', doc3([['objects', blist(['{"index": 1, "type": 840, "yaw": -90}', '{"index": 2, "type": 840, "yaw": 720.5}', '{"index": 3, "type": 840, "yaw": -0.004}'])]]));
  add('v3_object_pos_round', doc3([['objects', blist(['{"index": 1, "type": 842, "pos": [100.125, 100.124]}', '{"index": 2, "type": 842, "pos": [13999.995, 0.005]}'])]]));
  add('v3_objects_64', doc3([['objects', blist(Array.from({ length: 64 }, (_, i) => '{"index": ' + (i * 63) + ', "type": ' + (800 + 2 * i) + ', "yaw": ' + i * 5.5 + '}'))]]));
  add('v3_objects_and_buildings', doc3([
    ['author', 'tester'], ['modes', ['conquest', 'battle_royal']],
    ['objects', blist(['{"index": 41, "type": 840, "pos": [6200, 7300], "yaw": 45}'])],
    ['buildings', blist(['{"index": 40, "type": 944, "pos": [6100, 7100], "yaw": 180}'])],
    ['bases', raw('[{"id": 2, "pos": [6000.5, 7000], "yaw": 90}]')],
  ]));
  add('v3_buildings_only', doc3([['buildings', blist(['{"index": 2, "type": 940, "yaw": 10}'])]]));
  add('v3_objects_before_version', '{"objects":[{"index":5,"type":840,"pos":[1,2]}],"license":"CC0-1.0","map":3,"name":"Order","game":"loc","format_version":3,"format":"steelbound-map-variant"}');

  // ---- invalid: JSON
  add('empty', '');
  add('not_json', 'hello');
  add('top_array', '[]');
  add('trailing_comma_obj', doc().replace(/}$/, ',}'));
  add('trailing_comma_arr', doc([['modes', raw('["conquest",]')]]));
  add('text_after_end', doc() + ' x');
  add('two_values', doc() + doc());
  add('leading_zero', doc().replace('"map": 10', '"map": 010'));
  add('bad_escape', doc([['author', raw('"a\\qb"')]]));
  add('bad_u_escape', doc([['author', raw('"a\\u12g4"')]]));
  add('short_u_escape', doc([['author', raw('"a\\u12"')]]));
  add('raw_control_in_string', doc([['author', raw('"a\u0001b"')]]));
  add('raw_tab_in_string', doc([['author', raw('"a\tb"')]]));
  add('unclosed_string', '{"format": "steelbound-map-variant');
  add('unclosed_object', doc().replace(/}$/, ''));
  add('duplicate_key', doc([['map', 3]]));
  add('single_quotes', "{'format': 1}");
  add('nan_literal', doc([['variant_version', raw('NaN')]]));
  add('true_as_number', doc([['variant_version', raw('true')]]));
  add('null_value', doc([['author', raw('null')]]));
  add('depth_13', doc([['ctc', raw('{"home": [[[[[[[[[[[[[0]]]]]]]]]]]]]}')]]));
  add('too_many_values', doc([['description', 'x'], ['bases', raw('[' + Array.from({ length: 4100 }, () => '0').join(',') + ']')]]));
  add('file_too_large', doc([['description', 'x']]).replace('"x"', JSON.stringify('w '.repeat(33000))));
  add('backslash_nul', authorBytes([0x61, 0x62, 0x5c, 0x00, 0x63, 0x64])); // "ab\<NUL>cd"
  add('nul_byte_outside', Buffer.concat([B(doc()), Buffer.from([0])]));
  // ---- invalid: UTF-8
  add('utf8_overlong', authorBytes([0xc0, 0xaf]));
  add('utf8_truncated', authorBytes([0xe2, 0x82]));
  add('utf8_surrogate_raw', authorBytes([0xed, 0xa0, 0x80]));
  add('utf8_above_max', authorBytes([0xf4, 0x90, 0x80, 0x80]));
  add('utf8_bad_lead', authorBytes([0xff]));
  add('lone_low_surrogate_escape', doc([['author', raw('"\\udc00"')]]));
  add('lone_high_surrogate_escape', doc([['author', raw('"\\ud800x"')]]));
  add('nul_escape', doc([['author', raw('"a\\u0000b"')]]));
  // ---- invalid: schema
  add('format_missing', doc([], ['format']));
  add('format_wrong', doc().replace('steelbound-map-variant', 'steelbound-map-variants'));
  add('format_not_string', doc().replace('"steelbound-map-variant"', '1'));
  add('format_escaped_same_text', doc().replace('steelbound-map-variant', 'steelbound\\u002dmap-variant'));
  add('key_escaped', doc().replace('"map":', '"m\\u0061p":'));
  add('version_missing', doc([], ['format_version']));
  add('version_newer', doc().replace('"format_version": 1', '"format_version": 3'));
  add('version_1000', doc().replace('"format_version": 1', '"format_version": 1000'));
  add('version_2_decimal', doc().replace('"format_version": 1', '"format_version": 2.0'));
  add('version_zero', doc().replace('"format_version": 1', '"format_version": 0'));
  add('version_decimal', doc().replace('"format_version": 1', '"format_version": 1.0'));
  add('game_missing', doc([], ['game']));
  add('game_sb', doc().replace('"game": "loc"', '"game": "sb"'));
  add('game_other', doc().replace('"game": "loc"', '"game": "LOC"'));
  add('map_missing', doc([], ['map']));
  add('map_27', doc().replace('"map": 10', '"map": 27'));
  add('map_negative', doc().replace('"map": 10', '"map": -1'));
  add('map_decimal', doc().replace('"map": 10', '"map": 10.5'));
  add('map_exponent', doc().replace('"map": 10', '"map": 1e1'));
  add('map_string', doc().replace('"map": 10', '"map": "10"'));
  add('name_missing', doc([], ['name']));
  add('name_empty', doc().replace('"Synthetic Test Layout"', '""'));
  add('name_only_spaces', doc().replace('"Synthetic Test Layout"', '"   "'));
  add('name_only_path', doc().replace('"Synthetic Test Layout"', '"C:\\\\' + U + '\\\\x"'));
  add('name_64_bytes', doc([['name', 'x'.repeat(62) + 'é']]));
  add('author_48', doc([['author', 'z'.repeat(48)]]));
  add('desc_512', doc([['description', 'y'.repeat(512)]]));
  add('license_missing', doc([], ['license']));
  add('license_space', doc().replace('CC-BY-SA-4.0', 'CC BY'));
  add('license_empty', doc().replace('CC-BY-SA-4.0', ''));
  add('license_umlaut', doc().replace('CC-BY-SA-4.0', 'Lizenz-ä'));
  add('variant_version_0', doc([['variant_version', 0]]));
  add('variant_version_big', doc([['variant_version', 1000001]]));
  add('modes_empty', doc([['modes', []]]));
  add('modes_unknown', doc([['modes', ['conquest', 'deathmatch']]]));
  add('modes_repeated', doc([['modes', ['conquest', 'conquest']]]));
  add('modes_not_list', doc([['modes', 'conquest']]));
  add('reserved_mission', doc([['mission', raw('{}')]]));
  add('reserved_stage', doc([['stage', raw('[]')]]));
  add('unknown_top_key', doc([['comment', 'hi']]));
  add('bases_not_list', doc([['bases', raw('{}')]]));
  add('bases_17', doc([['bases', raw('[' + Array.from({ length: 17 }, (_, i) => '{"id": ' + i + ', "side": 1}').join(', ') + ']')]]));
  add('base_not_object', doc([['bases', raw('[1]')]]));
  add('base_no_id', doc([['bases', raw('[{"side": 1}]')]]));
  add('base_no_change', doc([['bases', raw('[{"id": 1}]')]]));
  add('base_id_64', doc([['bases', raw('[{"id": 64, "side": 1}]')]]));
  add('base_id_repeated', doc([['bases', raw('[{"id": 1, "side": 1}, {"id": 1, "yaw": 2}]')]]));
  add('base_pos_3', doc([['bases', raw('[{"id": 1, "pos": [1, 2, 3]}]')]]));
  add('base_pos_negative', doc([['bases', raw('[{"id": 1, "pos": [-0.01, 2]}]')]]));
  add('base_pos_too_far', doc([['bases', raw('[{"id": 1, "pos": [14000.01, 2]}]')]]));
  add('base_pos_round_over', doc([['bases', raw('[{"id": 1, "pos": [14000.005, 2]}]')]]));
  add('base_pos_exponent', doc([['bases', raw('[{"id": 1, "pos": [1e3, 2]}]')]]));
  add('base_pos_string', doc([['bases', raw('[{"id": 1, "pos": ["1", 2]}]')]]));
  add('base_yaw_too_big', doc([['bases', raw('[{"id": 1, "yaw": 36000.01}]')]]));
  add('base_side_2', doc([['bases', raw('[{"id": 1, "side": 2}]')]]));
  add('base_side_word', doc([['bases', raw('[{"id": 1, "side": "Neutral"}]')]]));
  add('base_strength_step', doc([['bases', raw('[{"id": 1, "strength": 15}]')]]));
  add('base_strength_500', doc([['bases', raw('[{"id": 1, "strength": 500}]')]]));
  add('base_strength_0', doc([['bases', raw('[{"id": 1, "strength": 0}]')]]));
  add('base_strength_decimal', doc([['bases', raw('[{"id": 1, "strength": 20.0}]')]]));
  add('base_unknown_key', doc([['bases', raw('[{"id": 1, "side": 1, "height": 3}]')]]));
  add('starts_11', doc([['battle_royal_starts', raw('[' + Array.from({ length: 11 }, (_, i) => '{"id": ' + (i % 10) + ', "yaw": 1}').join(', ') + ']')]]));
  add('start_id_10', doc([['battle_royal_starts', raw('[{"id": 10, "yaw": 1}]')]]));
  add('start_no_change', doc([['battle_royal_starts', raw('[{"id": 1}]')]]));
  add('start_pos_4', doc([['battle_royal_starts', raw('[{"id": 1, "pos": [1, 2, 3, 4]}]')]]));
  add('start_y_too_low', doc([['battle_royal_starts', raw('[{"id": 1, "pos": [1, -1000.01, 3]}]')]]));
  add('start_y_too_high', doc([['battle_royal_starts', raw('[{"id": 1, "pos": [1, 10000.01, 3]}]')]]));
  add('start_repeated', doc([['battle_royal_starts', raw('[{"id": 1, "yaw": 1}, {"id": 1, "yaw": 2}]')]]));
  add('start_unknown_key', doc([['battle_royal_starts', raw('[{"id": 1, "yaw": 1, "side": 0}]')]]));
  add('ctc_not_object', doc([['ctc', raw('[0, 1]')]]));
  add('ctc_home_same', doc([['ctc', raw('{"home": [2, 2]}')]]));
  add('ctc_home_one', doc([['ctc', raw('{"home": [2]}')]]));
  add('ctc_home_64', doc([['ctc', raw('{"home": [0, 64]}')]]));
  add('ctc_unknown_key', doc([['ctc', raw('{"home": [0, 1], "x": 1}')]]));
  add('match_not_object', doc([['match', raw('900')]]));
  add('match_time_59', doc([['match', raw('{"time_limit_s": 59}')]]));
  add('match_time_7201', doc([['match', raw('{"time_limit_s": 7201}')]]));
  add('match_time_decimal', doc([['match', raw('{"time_limit_s": 900.5}')]]));
  add('match_unknown_key', doc([['match', raw('{"lives": 3}')]]));
  add('huge_integer', doc().replace('"map": 10', '"map": 1000000000000'));
  // ---- invalid: single buildings
  const b1 = (e) => doc2([['buildings', blist([e])]]);
  add('v1_buildings', doc([['buildings', blist(['{"index": 1, "type": 940, "yaw": 1}'])]]));
  add('v1_buildings_empty_list', doc([['buildings', raw('[]')]]));
  add('v3_buildings', doc([['buildings', blist(['{"index": 1, "type": 940, "yaw": 1}'])]]).replace('"format_version": 1', '"format_version": 3'));
  add('building_type_base', b1('{"index": 1, "type": 936, "yaw": 1}'));
  add('building_type_941', b1('{"index": 1, "type": 941, "pos": [1, 1]}'));
  add('building_type_0', b1('{"index": 1, "type": 0, "yaw": 1}'));
  add('building_type_big', b1('{"index": 1, "type": 66476, "yaw": 1}'));
  add('building_type_decimal', b1('{"index": 1, "type": 940.0, "yaw": 1}'));
  add('building_type_exponent', b1('{"index": 1, "type": 9.4e2, "yaw": 1}'));
  add('building_type_string', b1('{"index": 1, "type": "940", "yaw": 1}'));
  add('building_type_missing', b1('{"index": 1, "yaw": 1}'));
  add('building_index_missing', b1('{"type": 940, "yaw": 1}'));
  add('building_index_4096', b1('{"index": 4096, "type": 940, "yaw": 1}'));
  add('building_index_negative', b1('{"index": -1, "type": 940, "yaw": 1}'));
  add('building_index_decimal', b1('{"index": 1.5, "type": 940, "yaw": 1}'));
  add('building_index_null', b1('{"index": null, "type": 940, "yaw": 1}'));
  add('building_no_change', b1('{"index": 1, "type": 940}'));
  add('building_index_repeated', doc2([['buildings', blist(['{"index": 1, "type": 940, "yaw": 1}', '{"index": 1, "type": 942, "yaw": 2}'])]]));
  add('building_index_repeated_far', doc2([['buildings', blist(['{"index": 9, "type": 940, "yaw": 1}', '{"index": 3, "type": 942, "yaw": 2}', '{"index": 9, "type": 946, "pos": [1, 2]}'])]]));
  add('building_pos_too_far', b1('{"index": 1, "type": 940, "pos": [14000.01, 5]}'));
  add('building_pos_round_over', b1('{"index": 1, "type": 940, "pos": [5, 14000.005]}'));
  add('building_pos_negative', b1('{"index": 1, "type": 940, "pos": [-0.01, 5]}'));
  add('building_pos_3', b1('{"index": 1, "type": 940, "pos": [1, 2, 3]}'));
  add('building_pos_1', b1('{"index": 1, "type": 940, "pos": [1]}'));
  add('building_pos_string', b1('{"index": 1, "type": 940, "pos": ["1", 2]}'));
  add('building_pos_exponent', b1('{"index": 1, "type": 940, "pos": [1e3, 2]}'));
  add('building_pos_object', b1('{"index": 1, "type": 940, "pos": {"x": 1, "z": 2}}'));
  add('building_yaw_too_big', b1('{"index": 1, "type": 940, "yaw": 36000.01}'));
  add('building_yaw_string', b1('{"index": 1, "type": 940, "yaw": "90"}'));
  add('building_unknown_key', b1('{"index": 1, "type": 940, "yaw": 1, "side": 0}'));
  add('building_key_y', b1('{"index": 1, "type": 940, "pos": [1, 2], "y": 3}'));
  add('building_not_object', doc2([['buildings', raw('[5]')]]));
  add('buildings_not_list', doc2([['buildings', raw('{}')]]));
  add('buildings_null', doc2([['buildings', raw('null')]]));
  add('buildings_65', doc2([['buildings', blist(Array.from({ length: 65 }, (_, i) => '{"index": ' + i + ', "type": 944, "yaw": ' + i + '}'))]]));
  add('buildings_duplicate_key', doc2([['buildings', raw('[]')], ['buildings', raw('[]')]]));

  // ---- invalid: other map objects
  const o1 = (e) => doc3([['objects', blist([e])]]);
  add('v1_objects', doc([['objects', blist(['{"index": 1, "type": 840, "yaw": 1}'])]]));
  add('v2_objects', doc2([['objects', blist(['{"index": 1, "type": 840, "yaw": 1}'])]]));
  add('v2_objects_empty_list', doc2([['objects', raw('[]')]]));
  add('v4_objects', doc([['objects', blist(['{"index": 1, "type": 840, "yaw": 1}'])]]).replace('"format_version": 1', '"format_version": 4'));
  add('object_type_base', o1('{"index": 1, "type": 936, "yaw": 1}'));
  add('object_type_building_940', o1('{"index": 1, "type": 940, "yaw": 1}'));
  add('object_type_building_946', o1('{"index": 1, "type": 946, "pos": [1, 1]}'));
  add('object_type_start', o1('{"index": 1, "type": 1184, "yaw": 1}'));
  add('object_type_end', o1('{"index": 1, "type": 65535, "yaw": 1}'));
  add('object_type_big', o1('{"index": 1, "type": 65536, "yaw": 1}'));
  add('object_type_negative', o1('{"index": 1, "type": -2, "yaw": 1}'));
  add('object_type_decimal', o1('{"index": 1, "type": 840.5, "yaw": 1}'));
  add('object_type_string', o1('{"index": 1, "type": "840", "yaw": 1}'));
  add('object_type_missing', o1('{"index": 1, "yaw": 1}'));
  add('object_index_missing', o1('{"type": 840, "yaw": 1}'));
  add('object_index_4096', o1('{"index": 4096, "type": 840, "yaw": 1}'));
  add('object_no_change', o1('{"index": 1, "type": 840}'));
  add('object_index_repeated', doc3([['objects', blist(['{"index": 1, "type": 840, "yaw": 1}', '{"index": 1, "type": 842, "yaw": 2}'])]]));
  add('object_index_in_buildings', doc3([['buildings', blist(['{"index": 7, "type": 940, "yaw": 1}'])], ['objects', blist(['{"index": 7, "type": 840, "yaw": 2}'])]]));
  add('object_index_in_buildings_reverse', doc3([['objects', blist(['{"index": 7, "type": 840, "yaw": 2}'])], ['buildings', blist(['{"index": 7, "type": 940, "yaw": 1}'])]]));
  add('object_pos_too_far', o1('{"index": 1, "type": 840, "pos": [14000.01, 5]}'));
  add('object_pos_3', o1('{"index": 1, "type": 840, "pos": [1, 2, 3]}'));
  add('object_yaw_too_big', o1('{"index": 1, "type": 840, "yaw": 36000.01}'));
  add('object_unknown_key', o1('{"index": 1, "type": 840, "yaw": 1, "side": 0}'));
  add('object_key_y', o1('{"index": 1, "type": 840, "pos": [1, 2], "y": 3}'));
  add('object_not_object', doc3([['objects', raw('[5]')]]));
  add('objects_not_list', doc3([['objects', raw('{}')]]));
  add('objects_null', doc3([['objects', raw('null')]]));
  add('objects_65', doc3([['objects', blist(Array.from({ length: 65 }, (_, i) => '{"index": ' + i + ', "type": 840, "yaw": ' + i + '}'))]]));
  add('objects_duplicate_key', doc3([['objects', raw('[]')], ['objects', raw('[]')]]));
  return c;
}

module.exports = { cases, doc };

if (require.main === module) {
  // node cases.js <dir>: write the cases as files (for a manual run of the client)
  const fs = require('fs');
  const path = require('path');
  const dir = process.argv[2];
  if (!dir) { console.error('usage: node cases.js <dir>'); process.exit(2); }
  fs.mkdirSync(dir, { recursive: true });
  for (const k of cases()) fs.writeFileSync(path.join(dir, k.name + '.sbmv.json'), k.bytes);
  console.log('wrote ' + cases().length + ' cases to ' + dir);
}

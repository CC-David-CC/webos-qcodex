// Generate minimal transport data for an isolated writer fixture.
// The fields need not represent meaningful drawing or document contents.
export function requiredFields(rule){
  if(rule.enum)return rule.enum[0];
  switch(rule.type){
    case 'object':return Object.fromEntries((rule.required??[]).map(k=>[k,requiredFields(rule.properties[k])]));
    case 'array':return Array.from({length:rule.minItems??1},()=>requiredFields(rule.items??{}));
    case 'integer':case 'number':return rule.minimum??1;
    case 'boolean':return true;
    case 'string':return 'x'.repeat(rule.minLength??1);
    default:return 'x';
  }
}

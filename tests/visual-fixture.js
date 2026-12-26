import {strFromU8, strToU8, unzipSync, zipSync} from 'fflate';
import {PNG} from 'pngjs';
import {officeFixture} from './office-fixture.js';
import {pdfFixture} from './pdf-fixture.js';

// The second page has no text layer, just a vector arrow and a raster image.
export function diagramPdf() {
  return pdfFixture(['Introduction', ''], ['', `
    q
    0.10 0.34 0.74 rg 72 352 156 88 re f
    0.19 0.21 0.25 rg 248 386 m 326 386 l 326 364 l 364 396 l 326 428 l 326 406 l 248 406 l h f
    156 0 0 88 384 352 cm
    BI /W 1 /H 1 /CS /RGB /BPC 8 /F /AHx ID
    e57827>
    EI
    Q`]);
}

const transform=(x,y,w,h)=>`<a:xfrm><a:off x="${x*9525}" y="${y*9525}"/><a:ext cx="${w*9525}" cy="${h*9525}"/></a:xfrm>`;
function shape(id,x,geometry,color,label) {
  return `<p:sp>
    <p:nvSpPr><p:cNvPr id="${id}" name="Node ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
    <p:spPr>${transform(x,200,200,140)}
      <a:prstGeom prst="${geometry}"><a:avLst/></a:prstGeom>
      <a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:ln><a:noFill/></a:ln>
    </p:spPr>
    <p:txBody><a:bodyPr anchor="ctr"/><a:lstStyle/><a:p><a:pPr algn="ctr"/>
      <a:r><a:rPr sz="2100" b="1"><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill><a:latin typeface="Arial"/></a:rPr>
      <a:t>${label}</a:t></a:r></a:p></p:txBody>
  </p:sp>`;
}

// Slide 2 is stored as slide1.xml. Slide 1 uses native shapes, slide 2 only a picture.
export function diagramDeck({portrait=false}={}) {
  const files=unzipSync(officeFixture('pptx'));
  const change=(name,from,to)=>{files[name]=strToU8(strFromU8(files[name]).replace(from,to));};
  change('[Content_Types].xml','</Types>','<Default Extension="png" ContentType="image/png"/><Override PartName="/ppt/slides/slide2.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>');
  change('ppt/presentation.xml','<p:sldId id="256"', '<p:sldId id="257" r:id="rId2"/><p:sldId id="256"');
  change('ppt/presentation.xml','cx="9144000" cy="6858000"',portrait?'cx="5143500" cy="9144000"':'cx="9144000" cy="5143500"');
  change('ppt/_rels/presentation.xml.rels','</Relationships>', '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>');
  const slide=body=>strToU8(strFromU8(files['ppt/slides/slide1.xml'])
    .replace('<p:sld ', '<p:sld xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" ')
    .replace(/<p:sp>.*<\/p:sp>/s,body));
  files['ppt/slides/slide2.xml']=slide(shape(2,100,'roundRect','1957BD','Input')+
    shape(3,380,'rightArrow','303540','')+shape(4,660,'roundRect','CB6114','Output'));
  files['ppt/slides/slide1.xml']=slide(`<p:pic>
    <p:nvPicPr><p:cNvPr id="2" name="Picture"/><p:cNvPicPr/><p:nvPr/></p:nvPicPr>
    <p:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>
    <p:spPr>${transform(60,60,420,420)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
  </p:pic>`);
  files['ppt/slides/_rels/slide1.xml.rels']=strToU8('<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image1.png"/></Relationships>');
  files['ppt/media/image1.png']=PNG.sync.write({width:2,height:2,data:Buffer.from('e57827ff1957bdff1957bdffe57827ff','hex')});
  return Buffer.from(zipSync(files));
}

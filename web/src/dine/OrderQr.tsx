import './order-qr.css';

export default function OrderQr(){
 const base=import.meta.env.BASE_URL+'dine/';
 return <details className="order-qr">
  <summary>顯示點餐 QR Code</summary>
  <div className="order-qr-content">
   <img src={base+'order-qr.png'} width="260" height="260" alt="安星水產泰山店線上點餐 QR Code"/>
   <div><h2>掃碼線上點餐</h2><p>客人用手機相機掃描，即可查看菜單、選擇餐點。</p><p>點餐後請將訂單傳送至官方 LINE，等店家回覆確認。</p>
    <div className="order-qr-actions"><a href={base+'order-qr.png'} download="安星水產-線上點餐QR.png">下載 QR 圖片</a><a href={base+'order-qr.html'} target="_blank" rel="noopener noreferrer">開啟列印版</a></div>
   </div>
  </div>
 </details>;
}

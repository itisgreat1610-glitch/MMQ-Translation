import type { UiLang } from "../i18n/types";

export interface SamplePhrase {
  label: string;
  labels: Record<UiLang, string>;
  text: string;
}

export const SAMPLE_PHRASES: Record<string, SamplePhrase[]> = {
  "km->vi": [
    {
      label: "Customs shipment check",
      labels: {
        en: "Customs shipment check",
        km: "ពិនិត្យទំនិញគយ",
        vi: "Kiểm tra hàng hải quan",
        zh: "海关货物查询",
      },
      text: "សួស្តី! ទំនិញរបស់យើងនឹងមកដល់ច្រកព្រំដែនបាវិតនៅម៉ោង ២ រសៀលថ្ងៃនេះ។ សូមជួយរៀបចំឯកសារគយឱ្យរួចរាល់ផង។",
    },
    {
      label: "Supplier pricing inquiry",
      labels: {
        en: "Supplier pricing inquiry",
        km: "សួរតម្លៃទំនិញ",
        vi: "Hỏi giá nhà cung cấp",
        zh: "询问供货价格",
      },
      text: "តើយើងអាចបញ្ជាទិញបន្ថែម ៥០០ គ្រឿងសម្រាប់ខែក្រោយបានទេ ហើយតម្លៃដឹកជញ្ជូនដល់ភ្នំពេញប៉ុន្មាន?",
    },
  ],
  "vi->km": [
    {
      label: "Delivery confirmation",
      labels: {
        en: "Delivery confirmation",
        km: "បញ្ជាក់ការដឹកជញ្ជូន",
        vi: "Xác nhận giao hàng",
        zh: "确认送货时间",
      },
      text: "Xin chào, lô hàng đã thông quan tại cửa khẩu Mộc Bài và dự kiến đến kho Phnom Penh trước 5 giờ chiều nay.",
    },
    {
      label: "Meeting schedule",
      labels: {
        en: "Meeting schedule",
        km: "កាលវិភាគប្រជុំ",
        vi: "Lịch họp ngày mai",
        zh: "明天会议安排",
      },
      text: "Chúng ta hãy bắt đầu cuộc họp lúc 9 giờ sáng mai để thống nhất kế hoạch giao hàng quý này.",
    },
  ],
  "km->en": [
    {
      label: "Project briefing",
      labels: {
        en: "Project briefing",
        km: "របាយការណ៍គម្រោង",
        vi: "Tóm tắt dự án",
        zh: "项目简报",
      },
      text: "សូមអរគុណដែលបានចូលរួមកិច្ចប្រជុំថ្ងៃនេះ។ យើងនឹងពិនិត្យមើលវឌ្ឍនភាពគម្រោង និងកាលវិភាគសម្រាប់ខែក្រោយ។",
    },
    {
      label: "Clinic appointment",
      labels: {
        en: "Clinic appointment",
        km: "ណាត់ជួបពេទ្យ",
        vi: "Đặt lịch khám bệnh",
        zh: "诊所预约看病",
      },
      text: "ខ្ញុំចង់ណាត់ជួបវេជ្ជបណ្ឌិតនៅថ្ងៃស្អែកព្រឹក ព្រោះខ្ញុំមានអាការៈឈឺក្បាល និងគ្រុនក្តៅស្រាល។",
    },
  ],
  "en->km": [
    {
      label: "Quality inspection",
      labels: {
        en: "Quality inspection",
        km: "ពិនិត្យគុណភាព",
        vi: "Kiểm tra chất lượng",
        zh: "质量检验",
      },
      text: "Please check all packaging labels before loading the containers and send us the signed inspection report.",
    },
    {
      label: "Contract renewal",
      labels: {
        en: "Contract renewal",
        km: "បន្តកិច្ចសន្យា",
        vi: "Gia hạn hợp đồng",
        zh: "续签合同",
      },
      text: "We are pleased to extend our partnership agreement for twelve months under the revised delivery schedule.",
    },
  ],
  "km->zh": [
    {
      label: "Factory schedule",
      labels: {
        en: "Factory schedule",
        km: "កាលវិភាគរោងចក្រ",
        vi: "Lịch sản xuất nhà máy",
        zh: "工厂排期",
      },
      text: "សូមបញ្ជាក់ថា ខ្សែសង្វាក់ផលិតកម្មទី ២ នឹងបញ្ចប់ការដំឡើងនៅថ្ងៃសុក្រនេះ ហើយអាចចាប់ផ្តើមសាកល្បងនៅថ្ងៃច័ន្ទ។",
    },
    {
      label: "Material order",
      labels: {
        en: "Material order",
        km: "បញ្ជាទិញវត្ថុធាតុដើម",
        vi: "Đặt nguyên liệu",
        zh: "订购原料",
      },
      text: "យើងត្រូវការវត្ថុធាតុដើមបន្ថែមឱ្យបានមុនថ្ងៃទី ២០ ខែនេះ ដើម្បីធានាថាការផលិតមិនមានការពន្យារពេល។",
    },
  ],
  "zh->km": [
    {
      label: "QC update",
      labels: {
        en: "QC update",
        km: "លទ្ធផលពិនិត្យគុណភាព",
        vi: "Cập nhật kiểm tra chất lượng",
        zh: "质检结果通知",
      },
      text: "这批样品的质量检验已经全部通过，请工厂按照确认的规格安排下周批量生产。",
    },
    {
      label: "Site visit",
      labels: {
        en: "Site visit",
        km: "ទស្សនកិច្ចទីតាំង",
        vi: "Chuyến thăm công trường",
        zh: "现场参观",
      },
      text: "我们明天上午十点抵达西哈努克港园区，请安排翻译和工程负责人一同接待。",
    },
  ],
  "zh->en": [
    {
      label: "Supply chain sync",
      labels: {
        en: "Supply chain sync",
        km: "កាលវិភាគកំពង់ផែ",
        vi: "Cập nhật lịch tàu",
        zh: "港口排期通知",
      },
      text: "由于港口排期调整，这批货柜的预计到港时间推迟两天，请提前通知下游客户。",
    },
    {
      label: "Technical review",
      labels: {
        en: "Technical review",
        km: "ពិនិត្យឯកសារបច្ចេកទេស",
        vi: "Rà soát kỹ thuật",
        zh: "技术文档确认",
      },
      text: "请确认最新版本的接口文档是否已经同步给新加坡和金边的开发团队。",
    },
  ],
  "en->zh": [
    {
      label: "Quarterly forecast",
      labels: {
        en: "Quarterly forecast",
        km: "ផែនការស្តុកប្រចាំត្រីមាស",
        vi: "Dự báo tồn kho quý",
        zh: "季度库存建议",
      },
      text: "Based on this quarter's demand across Southeast Asia, we recommend increasing safety stock by fifteen percent.",
    },
    {
      label: "Live call opening",
      labels: {
        en: "Live call opening",
        km: "ពាក្យស្វាគមន៍កិច្ចប្រជុំ",
        vi: "Mở đầu cuộc họp",
        zh: "会议开场白",
      },
      text: "Welcome everyone. This session is directly translated in real time—please speak naturally and pause briefly between key points.",
    },
  ],
  "vi->en": [
    {
      label: "Welcome & schedule",
      labels: {
        en: "Welcome & schedule",
        km: "ស្វាគមន៍ និងកាលវិភាគ",
        vi: "Chào mừng & lịch họp",
        zh: "欢迎与日程",
      },
      text: "Xin chào quý khách từ Singapore, cuộc họp hôm nay sẽ bắt đầu lúc 10 giờ sáng để trao đổi về kế hoạch hợp tác.",
    },
    {
      label: "Clinic visit",
      labels: {
        en: "Clinic visit",
        km: "ពិនិត្យសុខភាព",
        vi: "Đặt lịch khám sức khỏe",
        zh: "预约体检",
      },
      text: "Tôi muốn đặt lịch khám sức khỏe tổng quát vào sáng thứ Năm và nhờ bác sĩ tư vấn thêm về đơn thuốc này.",
    },
  ],
  "en->vi": [
    {
      label: "Project handoff",
      labels: {
        en: "Project handoff",
        km: "ពិនិត្យកាលវិភាគដឹកជញ្ជូន",
        vi: "Bàn giao dự án",
        zh: "项目交接",
      },
      text: "Thank you for joining us today. Please let us know when the team in Ho Chi Minh City is ready to review the shipment schedule.",
    },
    {
      label: "Appointment check",
      labels: {
        en: "Appointment check",
        km: "បញ្ជាក់ម៉ោងណាត់",
        vi: "Xác nhận địa chỉ & giờ đón",
        zh: "确认接送时间",
      },
      text: "Could you confirm the hotel address and pickup time for tomorrow morning's visit?",
    },
  ],
  "vi->zh": [
    {
      label: "Order confirmation",
      labels: {
        en: "Order confirmation",
        km: "បញ្ជាក់ការបញ្ជាទិញ",
        vi: "Xác nhận đơn hàng",
        zh: "订单确认",
      },
      text: "Xin xác nhận đơn hàng mới đã được duyệt và nhà máy sẽ giao đợt đầu tiên vào thứ Sáu tuần tới.",
    },
    {
      label: "Factory visit",
      labels: {
        en: "Factory visit",
        km: "ទស្សនកិច្ចរោងចក្រ",
        vi: "Thăm xưởng sản xuất",
        zh: "参观工厂",
      },
      text: "Ngày mai đoàn kỹ sư sẽ đến thăm xưởng lúc 9 giờ sáng, nhờ anh chuẩn bị mẫu sản phẩm mới để cùng kiểm tra.",
    },
  ],
  "zh->vi": [
    {
      label: "Shipment update",
      labels: {
        en: "Shipment update",
        km: "ព័ត៌មានការដឹកជញ្ជូន",
        vi: "Cập nhật lô hàng",
        zh: "发货通知",
      },
      text: "这批原料已经装船发出，预计下周二抵达胡志明市港口，请提前安排清关手续。",
    },
    {
      label: "Team meeting",
      labels: {
        en: "Team meeting",
        km: "ប្រជុំក្រុម",
        vi: "Họp nhóm sản xuất",
        zh: "团队会议",
      },
      text: "感谢大家今天参加会议，我们先确认下个月的生产排期和质量检验标准。",
    },
  ],
};
